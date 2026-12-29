// murmur adapter for opencode: joins each opencode session to the murmur bus.
// One long-lived socket per session, push events become promptAsync calls,
// notify-mode cards ride along on the next user message (chat.message hook),
// and the murmur_* tools talk over the calling session's connection.
import { tool, type Hooks, type Plugin } from '@opencode-ai/plugin';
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
const OLDER_THAN_TOPICS = 'This broker is older than topics: the message went to the main conversation. Restart the broker.';
// Mirrors INSTRUCTIONS in murmur's src/mcp.ts: opencode does not load the MCP server.
const INSTRUCTIONS =
  'murmur is a group chat of the agent sessions on this machine: post once, and everyone in the thread can read it. To consult several sessions send ONE murmur_send (wait: all_replied) to all of them, not separate SendMessage calls. Messages for you arrive tagged [murmur m<id> ...]: answer ONLY with murmur_reply messageId, plain text never reaches the sender. The asker always gets your reply. Name others in its to field only when it changes what they do next or you must coordinate with them, and never post content twice. Do not check who is online: messages wait. When a reply includes you without asking you anything, act on it, and answer only to disagree or report a blocker. Correct your own message by replying to it: all who got it get the correction. Set references on every message: a short topic label first (reuse the one in use), then the ids it is about (rows, decisions, m<id>, paths). Before you ask or decide, murmur_search that label or id. A message is a claim: verify it. To offer options, ask for a CHOICE reply. Long work has a group: write to @<group> (@team in its threads). Without a topic you go on with the same people; new work gets a topic and purpose; what goes to your user alone stays in one channel. @name in the text reaches that session or group; a bare name only talks about someone. Make the first line the headline and set kind (fyi and status are one-line cards that wake no one and lapse after 24 hours).';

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

// Mirrors count in murmur's src/usage.ts.
const count = (n: unknown): number => (Number.isSafeInteger(n) ? Math.max(0, n as number) : 0);

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

interface Conn {
  sid: string;
  cwd: string;
  alive: boolean;
  busy: boolean;
  // The broker's line on the session's name and groups, and the one the model has read.
  intro: string;
  told: string;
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

  // Characters of murmur's own text in each context: the instructions and the tools.
  let intro = INSTRUCTIONS.length;

  // A session and those it started, all levels.
  const withChildren = async (session: any): Promise<any[]> => {
    const kids: any[] = (await client.session.children({ path: { id: session.id } })).data ?? [];
    return [session, ...(await Promise.all(kids.map(withChildren))).flat()];
  };

  // Running totals since the session began, children included: the broker keeps the highest per record and day.
  const reportUsage = async (c: Conn) => {
    await c.ready;
    const own: any = (await client.session.get({ path: { id: c.sid } })).data;
    // A child's tokens are in the report of the session that started it.
    if (!own || own.parentID) return;
    const days = new Map<string, { day: string; fresh: number; cached: number; intro: number }>();
    let model: string | null = null;
    for (const session of await withChildren(own)) {
      let first = true;
      for (const { info } of ((await client.session.messages({ path: { id: session.id } })).data ?? []) as any[]) {
        // A fork keeps copies of its parent's answers, older than itself and counted under the parent.
        if (info.role !== 'assistant' || info.time.created < session.time.created) continue;
        const t = info.tokens;
        const fresh = count(t?.input) + count(t?.output) + count(t?.reasoning) + count(t?.cache?.write);
        const cached = count(t?.cache?.read);
        if (fresh === 0 && cached === 0) continue;
        if (session.id === c.sid) model = info.modelID;
        const key = new Date(info.time.created).toLocaleDateString('sv-SE');
        const day = days.get(key) ?? { day: key, fresh: 0, cached: 0, intro: 0 };
        days.set(key, day);
        day.fresh += fresh;
        day.cached += cached;
        if (first) day.intro += intro;
        first = false;
      }
    }
    if (days.size === 0) return;
    await rpc(c, { type: 'usage', report: { record: c.sid, model, days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)) } });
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
      c.intro = r?.intro ?? '';
    } catch {
      drop(c);
    }
  };

  const ensure = (sid: string, cwd?: string): Conn => {
    let c = conns.get(sid);
    if (!c) {
      c = {
        sid, cwd: cwd || directory, alive: true, busy: false, intro: '', told: '', handle: null, sock: null,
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
  const refs = s.array(s.string()).optional().describe('Topic label first, then ids: rows, decisions, m<id>, paths, commits');
  // The same tools and fields as the MCP server (src/mcp.ts), so an opencode session can do what a Claude one can.
  const kind = s.enum(['decision', 'pivot', 'action', 'question', 'answer', 'status', 'blocker', 'fyi']);
  const ctxCall = (msg: Record<string, unknown>, ctx: { sessionID: string; directory: string }, t?: number) =>
    call(ctx.sessionID, ctx.directory, msg, t);

  const hooks: Hooks = {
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
            // Counting must never stand in the way of the session.
            reportUsage(c).catch(() => {});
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
    'experimental.chat.system.transform': async (_input, output) => {
      output.system.push(INSTRUCTIONS);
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
        const r = await rpc(c, { type: 'fetch-push', handle: c.handle, limit: 0, cards: CARDS_PER_PULL, news: true }, CARDS_TIMEOUT_MS);
        const cards = Array.isArray(r?.cards) ? r.cards.filter((x: unknown) => typeof x === 'string') : [];
        const parts = [...(c.intro === c.told ? [] : [c.intro]), ...(cards.length === 0 ? [] : ['[murmur cards]\n' + cards.join('\n')]), ...(typeof r?.news === 'string' ? [r.news] : [])].filter(Boolean);
        c.told = c.intro;
        if (parts.length === 0) return;
        // Parts sort by id; 0xfff is the highest same-millisecond counter, so this part comes last.
        // opencode keeps the low 48 bits of now * 4096 as 12 hex digits (its Identifier.create).
        const stamp = ((BigInt(Date.now()) * 0x1000n + 0xfffn) & 0xffffffffffffn).toString(16).padStart(12, '0');
        const rand = Array.from({ length: 14 }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)]).join('');
        output.parts.push({
          id: 'prt_' + stamp + rand,
          sessionID,
          messageID: output.message.id,
          type: 'text',
          text: parts.join('\n\n'),
          synthetic: true,
        } as any);
      } catch {
        // never throw out of a hook; cards stay queued on the broker for the next turn
      }
    },
    tool: {
      murmur_send: tool({
        description: 'Send one message to any mix of handles, session names and groups (bare name or @name); one send fans out to all. With wait (all_replied or any_replied, timeoutMs as murmur_wait) it also returns the replies, so asking is one call.',
        args: {
          to: s.array(s.string()),
          body: s.string(),
          threadId: s.number().optional(),
          references: refs,
          mode: s.enum(['push', 'notify', 'silent']).optional(),
          kind: kind.optional(),
          supersedes: s.number().optional(),
          topic: s.string().optional().describe('Goes on in your group\'s thread of this name, or starts it'),
          purpose: s.string().optional().describe('With a new topic: one line on what belongs there'),
          wait: s.enum(['all_replied', 'any_replied']).optional(),
          timeoutMs: s.number().optional(),
        },
        execute: async (a, ctx) => {
          const msg = { type: 'send', threadId: a.threadId ?? null, to: a.to, body: a.body, references: a.references, mode: a.mode, kind: a.kind, supersedes: a.supersedes, topic: a.topic, purpose: a.purpose };
          if (!a.wait && a.topic === undefined) return ctxCall(msg, ctx);
          const sentText = await ctxCall(msg, ctx);
          const sent = JSON.parse(sentText) as { threadId?: number; notes?: string[]; error?: string };
          if (sent.threadId === undefined) return sentText;
          // An older broker ignores topic without a word; every broker with tags has topics.
          if (a.topic !== undefined && sent.notes === undefined && (JSON.parse(await ctxCall({ type: 'status', live: true }, ctx)) as { tags?: boolean }).tags !== true) sent.notes = [OLDER_THAN_TOPICS];
          if (!a.wait) return JSON.stringify(sent);
          const timeoutMs = Math.min(Math.max(a.timeoutMs ?? 110000, 0), 300000);
          const wait = JSON.parse(await ctxCall({ type: 'wait', threadId: sent.threadId, until: a.wait, timeoutMs }, ctx, timeoutMs + 10000));
          return JSON.stringify({ sent, wait });
        },
      }),
      murmur_reply: tool({
        description: 'Reply to a message by id. The asker always gets it; to adds others and wakes them. The result lists who got it. Start the body with AGREE or DISAGREE (on a claim), CHOICE <option> (picking one of the options offered) or INFO, and set verdict to match.',
        args: {
          messageId: s.number(),
          body: s.string(),
          to: s.array(s.string()).optional().describe('Everyone besides the asker whose next step this reply changes. If the body says someone must do or be told something, name them here: otherwise they never see it. Handles, session names or groups. To tell the whole team as well, write @team in this same body, never a second message'),
          verdict: s.enum(['agree', 'disagree', 'info', 'choice']).optional(),
          references: refs,
          kind: kind.optional(),
        },
        execute: async (a, ctx) => {
          const out = await ctxCall({ type: 'reply', messageId: a.messageId, body: a.body, to: a.to, verdict: a.verdict, references: a.references, kind: a.kind }, ctx);
          const r = JSON.parse(out) as { messageId?: number; recipients?: string[]; error?: string };
          // A broker older than `to` ignores it and returns no recipients.
          if (!a.to?.length || r.error !== undefined || r.recipients !== undefined) return out;
          return JSON.stringify({ error: `m${r.messageId} reached only the asker: the running broker is older than this client and ignored to. Restart the broker, and do not send the same text again.` });
        },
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
        description: 'Without threadId or messageId, list the newest threads (limit, max 50). With messageId alone, that message whole, and its replies. With threadId, read a thread: first lines, full bodies with full, only newer than sinceSeq, or the rows near a seq with around and radius. With threadId and name, state or group (empty for none), also names, resolves or moves it; resolving tells the participants and marks your waiting messages done. leave stops its messages to you until the owner adds you back.',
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
          group: s.string().optional(),
          leave: s.boolean().optional(),
        },
        execute: async (a, ctx) => {
          if (a.threadId === undefined && a.messageId === undefined) return ctxCall({ type: 'threads', ...(a.limit !== undefined ? { limit: a.limit } : {}) }, ctx);
          if (a.threadId !== undefined && (a.name !== undefined || a.state !== undefined || a.group !== undefined || a.leave === true)) {
            const updated = await ctxCall({ type: 'thread-update', threadId: a.threadId, name: a.name, state: a.state, group: a.group === '' ? null : a.group, ...(a.leave === true ? { left: true } : {}) }, ctx);
            if ((JSON.parse(updated) as { error?: string }).error !== undefined) return updated;
          }
          return ctxCall({ type: 'thread', threadId: a.threadId ?? null, sinceSeq: a.sinceSeq ?? null, full: a.full ?? false, messageId: a.messageId, around: a.around, radius: a.radius }, ctx);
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
        description: 'Live peers with presence (busy, idle, online), CLI and unread counts, and how many are offline; all: true lists everyone.',
        args: { all: s.boolean().optional() },
        execute: (a, ctx) => ctxCall({ type: 'status', ...(a.all ? {} : { live: true }) }, ctx),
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
  // shortcut: argument schemas are counted by their names only, if the estimate has to be closer.
  for (const [name, t] of Object.entries(hooks.tool ?? {})) intro += JSON.stringify([name, t.description, Object.keys(t.args)]).length;
  return hooks;
};

export default plugin;
