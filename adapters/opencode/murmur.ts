// murmur adapter for opencode: joins each opencode session to the murmur bus.
// One long-lived socket per session, push events become promptAsync calls,
// notify-mode cards ride along on the next user message (chat.message hook),
// and the murmur_* tools talk over the calling session's connection.
import { tool, type Plugin } from '@opencode-ai/plugin';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readlinkSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.MURMUR_HOME || join(homedir(), '.murmur');
const RETRY_MS = 5000;
const CARDS_TIMEOUT_MS = 3000; // a slow broker must not hold a turn back
// Mirrors CARDS_PER_PULL in murmur's src/protocol.ts (adapters cannot import src).
const CARDS_PER_PULL = 20;

let hostStart = '';
try {
  hostStart = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], {
    env: { ...process.env, LC_ALL: 'C' },
    encoding: 'utf8',
  }).trim();
} catch {
  // leave empty; the broker will refuse the announce and we retry quietly
}
// What the broker keeps with a host (src/machine.ts): the boot id, and the host
// name as a label; neither when there is no boot id, so the broker reads this
// as an old client of its own machine.
// A hash that names the machine across reboots (src/machine.ts readFingerprint):
// the raw system id never leaves the machine.
function machineFingerprint(): string | undefined {
  const attempt = (read: () => string): string => {
    try {
      return read();
    } catch {
      return '';
    }
  };
  let raw = '';
  if (process.platform === 'linux') {
    raw = attempt(() => readFileSync('/etc/machine-id', 'utf8').trim());
    raw = /^[0-9a-f]{32}$/.test(raw) ? raw : attempt(() => readFileSync('/var/lib/dbus/machine-id', 'utf8').trim());
    raw = /^[0-9a-f]{32}$/.test(raw) ? raw : '';
  } else if (process.platform === 'darwin') {
    raw = attempt(() => /"IOPlatformUUID"\s*=\s*"([0-9a-f-]{36})"/i.exec(execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 1000 }))?.[1] ?? '');
  }
  return raw === '' ? undefined : createHash('sha256').update('murmur-machine:' + raw).digest('hex').slice(0, 32);
}

function machineRef(): { machine?: string; machineName?: string; machineFingerprint?: string } {
  try {
    const raw =
      process.platform === 'linux'
        ? readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')
        : process.platform === 'darwin'
          ? execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', timeout: 1000 })
          : '';
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(raw);
    if (uuid !== null) {
      // On Linux the pid namespace is part of the machine: a process table is one machine's.
      let namespace = '';
      try {
        namespace = process.platform === 'linux' ? (/\[(\d+)\]/.exec(readlinkSync('/proc/self/ns/pid'))?.[1] ?? '') : '';
      } catch {
        // no namespace to read
      }
      const fingerprint = machineFingerprint();
      return { machine: uuid[0].toLowerCase() + (namespace === '' ? '' : ':' + namespace), machineName: hostname(), ...(fingerprint !== undefined ? { machineFingerprint: fingerprint } : {}) };
    }
  } catch {
    // no boot id
  }
  return {};
}
// Seconds since this machine booted, read when a message is serialized (src/machine.ts readUptime).
function machineUptime(): number | undefined {
  try {
    if (process.platform === 'linux') {
      const seconds = Number.parseFloat(readFileSync('/proc/uptime', 'utf8'));
      return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : undefined;
    }
    if (process.platform === 'darwin') {
      const out = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.boottime'], { encoding: 'utf8', timeout: 1000 });
      const booted = /sec\s*=\s*(\d+)/.exec(out)?.[1];
      return booted === undefined ? undefined : Math.max(0, Math.floor(Date.now() / 1000) - Number(booted));
    }
  } catch {
    // no uptime
  }
  return undefined;
}
const machine = machineRef();
const host = {
  hostPid: process.pid,
  hostStart,
  ...machine,
  get machineUptime(): number | undefined {
    return machine.machine === undefined ? undefined : machineUptime();
  },
};

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

interface Conn {
  sid: string;
  cwd: string;
  alive: boolean;
  busy: boolean;
  handle: string | null;
  sock: Socket | null;
  buf: string;
  nextId: number;
  pending: Map<number, Pending>;
  retry: ReturnType<typeof setTimeout> | null;
  ready: Promise<void>;
}

const plugin: Plugin = async ({ client, directory }) => {
  const conns = new Map<string, Conn>();

  const fail = (p: Pending, msg: string) => {
    clearTimeout(p.timer);
    p.reject(new Error(msg));
  };

  const drop = (c: Conn) => {
    for (const p of c.pending.values()) fail(p, 'murmur connection closed');
    c.pending.clear();
    c.sock?.destroy();
    c.sock = null;
    if (c.alive && !c.retry) {
      c.retry = setTimeout(() => {
        c.retry = null;
        if (c.alive) c.ready = open(c);
      }, RETRY_MS);
    }
  };

  const rpc = (c: Conn, msg: Record<string, unknown>, timeoutMs = 15000): Promise<any> =>
    new Promise((resolve, reject) => {
      if (!c.sock) return reject(new Error('murmur broker not connected'));
      const id = c.nextId++;
      const timer = setTimeout(() => {
        c.pending.delete(id);
        reject(new Error('murmur request timed out'));
      }, timeoutMs);
      c.pending.set(id, { resolve, reject, timer });
      c.sock.write(JSON.stringify({ v: 2, id, ...msg }) + '\n');
    });

  const lifecycle = (c: Conn, event: string) =>
    rpc(c, {
      type: 'session',
      event,
      client: 'opencode',
      cliSessionId: c.sid,
      host,
      cwd: c.cwd,
      listen: true,
    });

  const post = async (c: Conn, text: string) => {
    const r: any = await client.session.promptAsync({
      path: { id: c.sid },
      body: { parts: [{ type: 'text', text }] },
    });
    if (r && r.error) throw new Error('promptAsync failed');
  };

  const onEvent = async (c: Conn, m: any) => {
    if (m.event === 'push') {
      const text = m.payload?.text;
      const mid = m.payload?.message?.id;
      if (typeof text !== 'string') return;
      await post(c, text);
      if (typeof mid === 'number') await rpc(c, { type: 'delivered', ids: [mid] });
    } else if (m.event === 'notification' && !c.busy && Array.isArray(m.payload)) {
      const details = m.payload.map((n: any) => n?.detail).filter(Boolean);
      if (details.length) await post(c, '[murmur notice] ' + details.join('; '));
    }
  };

  const onLine = (c: Conn, line: string) => {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.type === 'event') {
      onEvent(c, m).catch(() => {});
      return;
    }
    const p = c.pending.get(m.id);
    if (!p) return;
    c.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error?.message ?? 'murmur error'));
  };

  const open = async (c: Conn): Promise<void> => {
    try {
      const token = readFileSync(join(HOME, 'token'), 'utf8').trim();
      const sock = await new Promise<Socket>((resolve, reject) => {
        const s = connect(join(HOME, 'bus.sock'));
        s.once('connect', () => resolve(s));
        s.once('error', reject);
      });
      c.sock = sock;
      c.buf = '';
      c.nextId = 1;
      sock.setEncoding('utf8');
      sock.on('data', (d: string) => {
        c.buf += d;
        let i;
        while ((i = c.buf.indexOf('\n')) >= 0) {
          const line = c.buf.slice(0, i);
          c.buf = c.buf.slice(i + 1);
          if (line) onLine(c, line);
        }
      });
      sock.on('error', () => {});
      sock.on('close', () => {
        if (c.sock === sock) drop(c);
      });
      await rpc(c, { type: 'auth', token });
      const r = await lifecycle(c, 'session-start');
      c.handle = r?.handle ?? c.handle;
    } catch {
      drop(c);
    }
  };

  const ensure = (sid: string, cwd?: string): Conn => {
    let c = conns.get(sid);
    if (!c) {
      c = {
        sid, cwd: cwd || directory, alive: true, busy: false, handle: null, sock: null,
        buf: '', nextId: 1, pending: new Map(), retry: null, ready: Promise.resolve(),
      };
      conns.set(sid, c);
      c.ready = open(c);
    }
    return c;
  };

  const send = (sid: string, event: string) => {
    const c = conns.get(sid);
    if (c?.sock) lifecycle(c, event).catch(() => {});
  };

  const setBusy = (sid: string, cwd?: string) => {
    const c = ensure(sid, cwd);
    if (c.busy) return;
    c.busy = true;
    send(sid, 'prompt');
  };

  const call = async (sid: string, cwd: string, msg: Record<string, unknown>, timeoutMs?: number) => {
    try {
      const c = ensure(sid, cwd);
      await c.ready;
      return JSON.stringify(await rpc(c, msg, timeoutMs));
    } catch (e) {
      return JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
    }
  };

  const s = tool.schema;
  const refs = s.array(s.string()).optional();
  // The same tools and fields as the MCP server (src/mcp.ts), so an opencode session can do what a Claude one can.
  const kind = s.enum(['decision', 'pivot', 'action', 'question', 'answer', 'status', 'blocker', 'fyi']);
  const ctxCall = (msg: Record<string, unknown>, ctx: { sessionID: string; directory: string }, t?: number) =>
    call(ctx.sessionID, ctx.directory, msg, t);

  return {
    event: async ({ event }) => {
      try {
        const e: any = event;
        const p = e.properties ?? {};
        switch (e.type) {
          case 'session.created':
            ensure(p.info.id, p.info.directory);
            break;
          case 'session.status':
            if (p.status?.type === 'busy') setBusy(p.sessionID);
            break;
          case 'session.idle': {
            const c = ensure(p.sessionID);
            c.busy = false;
            send(p.sessionID, 'stop');
            break;
          }
          case 'session.deleted': {
            const c = conns.get(p.info.id);
            if (!c) break;
            c.alive = false;
            if (c.retry) clearTimeout(c.retry);
            const end = c.sock ? lifecycle(c, 'session-end').catch(() => {}) : Promise.resolve();
            end.finally(() => drop(c));
            conns.delete(p.info.id);
            break;
          }
        }
      } catch {
        // never throw out of a hook
      }
    },
    // Notify-mode messages wait as one-line cards. chat.message runs before the user message is
    // saved and sent (@opencode-ai/plugin dist/index.d.ts, Hooks['chat.message'], output.parts), so a
    // synthetic text part joins the turn that is starting; promptAsync would start a turn of its own.
    'chat.message': async ({ sessionID }, output) => {
      try {
        setBusy(sessionID);
        const c = ensure(sessionID);
        await c.ready;
        if (!c.handle) return;
        const r = await rpc(c, { type: 'fetch-push', handle: c.handle, limit: 0, cards: CARDS_PER_PULL }, CARDS_TIMEOUT_MS);
        const cards = Array.isArray(r?.cards) ? r.cards.filter((x: unknown) => typeof x === 'string') : [];
        if (cards.length === 0) return;
        // Parts sort by id; 0xfff is the highest same-millisecond counter, so this part comes last.
        // opencode keeps the low 48 bits of now * 4096 as 12 hex digits (its Identifier.create).
        const stamp = ((BigInt(Date.now()) * 0x1000n + 0xfffn) & 0xffffffffffffn).toString(16).padStart(12, '0');
        const rand = Array.from({ length: 14 }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)]).join('');
        output.parts.push({
          id: 'prt_' + stamp + rand,
          sessionID,
          messageID: output.message.id,
          type: 'text',
          text: '[murmur cards]\n' + cards.join('\n'),
          synthetic: true,
        } as any);
      } catch {
        // never throw out of a hook; cards stay queued on the broker for the next turn
      }
    },
    tool: {
      murmur_send: tool({
        description: 'Send one message to any mix of handles, session names and groups (bare name or @name); one send fans out to all. With wait (all_replied or any_replied, timeoutMs as murmur_wait) it also waits and returns the replies, so asking is one call. A send to one group without threadId continues that group\'s conversation; set newThread to start a separate topic.',
        args: {
          to: s.array(s.string()),
          body: s.string(),
          threadId: s.number().optional(),
          references: refs,
          mode: s.enum(['push', 'notify', 'silent']).optional(),
          kind: kind.optional(),
          supersedes: s.number().optional(),
          newThread: s.boolean().optional(),
          wait: s.enum(['all_replied', 'any_replied']).optional(),
          timeoutMs: s.number().optional(),
        },
        execute: async (a, ctx) => {
          const msg = { type: 'send', threadId: a.threadId ?? null, to: a.to, body: a.body, references: a.references, mode: a.mode, kind: a.kind, supersedes: a.supersedes, newThread: a.newThread };
          if (!a.wait) return ctxCall(msg, ctx);
          const sentText = await ctxCall(msg, ctx);
          const sent = JSON.parse(sentText) as { threadId?: number; error?: string };
          if (sent.threadId === undefined) return sentText;
          const timeoutMs = Math.min(Math.max(a.timeoutMs ?? 110000, 0), 300000);
          const wait = JSON.parse(await ctxCall({ type: 'wait', threadId: sent.threadId, until: a.wait, timeoutMs }, ctx, timeoutMs + 10000));
          return JSON.stringify({ sent, wait });
        },
      }),
      murmur_reply: tool({
        description: 'Reply to a murmur message; it goes to whoever is waiting for it and anyone in the thread can read it, so start the body with AGREE, DISAGREE, CHOICE <option> (picking one of the options offered) or INFO.',
        args: {
          messageId: s.number(),
          body: s.string(),
          verdict: s.enum(['agree', 'disagree', 'info', 'choice']).optional(),
          references: refs,
          kind: kind.optional(),
        },
        execute: (a, ctx) =>
          ctxCall({ type: 'reply', messageId: a.messageId, body: a.body, verdict: a.verdict, references: a.references, kind: a.kind }, ctx),
      }),
      murmur_ack: tool({
        description: 'Tell senders you saw these messages and will answer later.',
        args: { ids: s.array(s.number()) },
        execute: (a, ctx) => ctxCall({ type: 'ack', ids: a.ids }, ctx),
      }),
      murmur_search: tool({
        description: 'Search every message (words or exact ids like m5936, ports, paths; word* for prefix). Filter by kinds, sender, threadId; current drops superseded decisions. Zoom into a hit with murmur_thread threadId around <seq>.',
        args: {
          query: s.string(),
          kinds: s.array(kind).optional(),
          sender: s.string().optional(),
          threadId: s.number().optional(),
          current: s.boolean().optional(),
          limit: s.number().optional(),
        },
        execute: (a, ctx) =>
          ctxCall({ type: 'search', query: a.query, kinds: a.kinds, sender: a.sender, threadId: a.threadId, current: a.current, limit: a.limit }, ctx),
      }),
      murmur_thread: tool({
        description: 'Without threadId, list the newest threads (limit, max 50). Else read a thread: first lines by default, full bodies with full, only newer than sinceSeq. With messageId, only that message and the replies to it (the question you care about), full bodies. With around (a seq) and radius, the rows near it. With name or state (open, resolved), it also names or resolves the thread; resolving posts a notice to the participants and marks your waiting messages done.',
        args: {
          threadId: s.number().optional(),
          limit: s.number().optional(),
          sinceSeq: s.number().optional(),
          full: s.boolean().optional(),
          messageId: s.number().optional(),
          around: s.number().optional(),
          radius: s.number().optional(),
          name: s.string().optional(),
          state: s.enum(['open', 'resolved']).optional(),
        },
        execute: async (a, ctx) => {
          if (a.threadId === undefined) return ctxCall({ type: 'threads', ...(a.limit !== undefined ? { limit: a.limit } : {}) }, ctx);
          if (a.name !== undefined || a.state !== undefined) {
            const updated = await ctxCall({ type: 'thread-update', threadId: a.threadId, name: a.name, state: a.state }, ctx);
            if ((JSON.parse(updated) as { error?: string }).error !== undefined) return updated;
          }
          return ctxCall({ type: 'thread', threadId: a.threadId, sinceSeq: a.sinceSeq ?? null, full: a.full ?? false, messageId: a.messageId, around: a.around, radius: a.radius }, ctx);
        },
      }),
      murmur_wait: tool({
        description: 'Wait until all or any recipients of a murmur thread have replied.',
        args: {
          threadId: s.number(),
          until: s.enum(['all_replied', 'any_replied']),
          timeoutMs: s.number().optional(),
        },
        execute: (a, ctx) => {
          const timeoutMs = Math.min(Math.max(a.timeoutMs ?? 110000, 0), 300000);
          return ctxCall({ type: 'wait', threadId: a.threadId, until: a.until, timeoutMs }, ctx, timeoutMs + 10000);
        },
      }),
      murmur_status: tool({
        description: 'Show murmur peers, presence and delivery status.',
        args: {},
        execute: (_a, ctx) => ctxCall({ type: 'status' }, ctx),
      }),
      murmur_groups: tool({
        description: 'Create, list, change or delete murmur groups.',
        args: {
          action: s.enum(['create', 'list', 'add', 'remove', 'delete']),
          name: s.string().optional(),
          members: s.array(s.string()).optional(),
        },
        execute: (a, ctx) => ctxCall({ type: 'groups', action: a.action, name: a.name, members: a.members }, ctx),
      }),
      murmur_name: tool({
        description: 'Rename this session on the murmur bus.',
        args: { handle: s.string() },
        execute: (a, ctx) =>
          ctxCall({ type: 'register', clientKind: 'adapter', host, handle: a.handle }, ctx),
      }),
    },
  };
};

export default plugin;
