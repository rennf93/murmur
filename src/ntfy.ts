import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Access } from './access.js';
import { defaultHost } from './address.js';
import { block, damaged, readObject, replaceFile } from './jsonfile.js';
import { firstLine } from './protocol.js';
import type { NtfyState, NtfyTestResult } from './protocol.js';
import type { Sent, Store, Waiting } from './store.js';

// Tells the owner's phone, through an ntfy server, that something waits. One
// notification for each conversation, cleared once nothing there waits.

export interface NtfyTopic {
  topic: string;
  // Only what was written after the topic was turned on counts.
  since: number;
  headline: boolean;
  on: boolean;
}

export interface NtfySetup {
  on: boolean;
  server: string;
  token: string | null;
  // By group name; NO_GROUP holds the threads without one.
  topics: Record<string, NtfyTopic>;
}

export const NO_GROUP = '';
export const TOPIC_RE = /^[-_A-Za-z0-9]{1,64}$/;
export const TOKEN_RE = /^[!-~]{1,200}$/;
const GRACE_MS = 60_000;
const AGAIN_MS = 10 * 60_000;
const SOON_MS = 1000;
const SEND_MS = 10_000;
const PAUSE_MAX_MINUTES = 60;
const HEADLINE_MAX = 120;

// Every reason is one of these, with a status at most: never the server, a topic, the token or the text of a network error.
const UNREACHABLE = 'could not reach the server';
const TOO_MANY = 'too many messages (429)';
const DAMAGED = 'the setup file is damaged';
const NO_TOPIC = 'there is no topic here yet';
function refusal(status: number): string {
  const named: Record<number, string> = { 401: 'the server refused the token', 403: 'the server refused the request', 404: 'the server has no such address' };
  if (named[status] !== undefined) {
    return named[status] + ' (' + String(status) + ')';
  }
  return status >= 300 && status < 400 ? 'the server redirected (' + String(status) + ')' : 'the server answered ' + String(status);
}

export const newTopic = (): string => 'murmur-' + randomBytes(16).toString('base64url');

// The origin of an http or https address that is nothing but that, else null.
export function validServer(v: unknown): string | null {
  if (typeof v !== 'string' || !URL.canParse(v)) {
    return null;
  }
  const url = new URL(v);
  const bare = url.username === '' && url.password === '' && url.pathname === '/' && !/[?#]/.test(v);
  return bare && (url.protocol === 'http:' || url.protocol === 'https:') ? url.origin : null;
}

const offSetup = (): NtfySetup => ({ on: false, server: 'https://ntfy.sh', token: null, topics: {} });

function validTopic(t: unknown): boolean {
  const e = t as Partial<NtfyTopic> | null;
  return typeof e?.topic === 'string' && TOPIC_RE.test(e.topic) && typeof e.since === 'number' && typeof e.headline === 'boolean' && typeof e.on === 'boolean';
}

function validSetup(s: NtfySetup): boolean {
  const token = s.token === null || (typeof s.token === 'string' && TOKEN_RE.test(s.token));
  const topics = typeof s.topics === 'object' && s.topics !== null && !Array.isArray(s.topics) && Object.values(s.topics).every(validTopic);
  return typeof s.on === 'boolean' && validServer(s.server) !== null && token && topics;
}

// ntfy.json: the broker and the dashboard server both work on it.
export class NtfyFile {
  private readonly file: string;

  constructor(private readonly home: string) {
    this.file = join(home, 'ntfy.json');
  }

  // Null when it was never set up.
  find(): NtfySetup | null {
    const parsed = readObject(this.file);
    if (parsed === null) {
      return null;
    }
    const setup = { ...offSetup(), ...parsed } as NtfySetup;
    if (!validSetup(setup)) {
      throw damaged(this.file);
    }
    return setup;
  }

  read(): NtfySetup {
    return this.find() ?? offSetup();
  }

  update(change: (s: NtfySetup) => void): void {
    replaceFile(this.home, this.file, block, () => {
      const setup = this.read();
      change(setup);
      return [setup, undefined];
    });
  }
}

export const topicOf = (setup: NtfySetup, group: string | null): NtfyTopic | undefined => {
  const key = group ?? NO_GROUP;
  return Object.hasOwn(setup.topics, key) ? setup.topics[key] : undefined;
};

// No half of a surrogate pair at the cut.
const clip = (s: string): string => s.slice(0, HEADLINE_MAX).replace(/[\uD800-\uDBFF]$/, '');

export class Ntfy {
  private readonly file: NtfyFile;
  private setup = offSetup();
  // Set up once: what stands may need clearing even while off.
  private configured = false;
  private reason: string | undefined;
  private timer: NodeJS.Timeout | null = null;
  private timerAt = Infinity;
  private nextAt = Infinity;
  private busy = false;
  private readonly stopper = new AbortController();
  // Until when nothing is sent or cleared, after a 429.
  private pausedUntil = 0;
  private readonly pauses = new Map<string, { failed: number; until: number; reason: string }>();
  // The run under way, or the last one.
  done: Promise<void> = Promise.resolve();

  constructor(private readonly home: string, private readonly store: Store, private readonly host: () => Promise<string> = defaultHost) {
    this.file = new NtfyFile(home);
  }

  start(): void {
    this.load();
    if (this.configured) {
      this.schedule(Date.now() + SOON_MS);
    }
  }

  // The bus changed.
  poke(): void {
    if (this.setup.on) {
      this.schedule(Date.now() + SOON_MS);
    }
  }

  reload(): void {
    const before = this.setup;
    this.load();
    if (JSON.stringify(this.setup) !== JSON.stringify(before)) {
      this.pauses.clear();
    }
    if (this.setup.server !== before.server || this.setup.token !== before.token) {
      this.pausedUntil = 0;
    }
    this.schedule(Date.now());
  }

  state(): NtfyState {
    const now = Date.now();
    const failures = Object.entries(this.setup.topics).flatMap(([group, { topic }]) => {
      const p = this.pauses.get(topic);
      return p !== undefined && p.until > now ? [{ group: group === NO_GROUP ? null : group, reason: p.reason, until: p.until }] : [];
    });
    return {
      on: this.setup.on,
      failures,
      ...(this.pausedUntil > now ? { pausedUntil: this.pausedUntil } : {}),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
    };
  }

  async test(group: string | null): Promise<NtfyTestResult> {
    const entry = topicOf(this.setup, group);
    if (entry === undefined) {
      return { sent: false, reason: this.reason ?? NO_TOPIC };
    }
    const failed = await this.publish({ topic: entry.topic, title: 'murmur', message: 'A test from murmur' });
    if (failed !== null) {
      return { sent: false, reason: failed };
    }
    this.schedule(Date.now());
    return { sent: true };
  }

  renameGroup(from: string, to: string): void {
    this.move(from, (s, entry) => {
      s.topics[to] = entry;
    });
  }

  dropGroup(name: string): void {
    this.move(name, () => undefined);
    this.schedule(Date.now());
  }

  async stop(): Promise<void> {
    this.stopper.abort();
    this.unschedule();
    await this.done;
  }

  private move(from: string, to: (s: NtfySetup, entry: NtfyTopic) => void): void {
    if (topicOf(this.setup, from) === undefined) {
      return;
    }
    try {
      this.file.update((s) => {
        const entry = topicOf(s, from);
        if (entry !== undefined) {
          delete s.topics[from];
          to(s, entry);
        }
      });
    } catch {
      // Reported by load.
    }
    this.load();
  }

  private load(): void {
    this.reason = undefined;
    try {
      const found = this.file.find();
      this.configured = found !== null;
      this.setup = found ?? offSetup();
    } catch {
      this.configured = false;
      this.setup = offSetup();
      this.reason = DAMAGED;
    }
  }

  private unschedule(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = null;
    this.timerAt = Infinity;
  }

  // One timer, for the earliest thing asked for.
  private schedule(at: number): void {
    if (this.stopper.signal.aborted || at >= this.timerAt) {
      return;
    }
    this.unschedule();
    this.timerAt = at;
    this.timer = setTimeout(() => this.run(), Math.max(0, at - Date.now()));
    this.timer.unref();
  }

  private run(): void {
    this.unschedule();
    // The run under way sees what changed before its next request.
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.done = this.compare()
      // No request to a session waits for this or fails by it.
      .catch(() => undefined)
      .then(() => {
        this.busy = false;
        this.schedule(this.nextAt);
      });
  }

  // One request at a time, each chosen from what the bus and the setup say just before it.
  private async compare(): Promise<void> {
    let more = true;
    while (more && !this.stopper.signal.aborted) {
      this.nextAt = Infinity;
      more = await this.step();
    }
  }

  // Makes the next request that is due. False when there is none.
  private async step(): Promise<boolean> {
    const owner = this.setup.on ? this.store.listPeers().find((p) => p.isOwner) : undefined;
    const waiting = new Map((owner === undefined ? [] : this.store.waitingOwner(owner.handle)).map((w) => [w.conversation, w]));
    for (const row of this.store.ntfyStanding()) {
      const waits = waiting.get(row.conversation);
      const entry = waits === undefined ? undefined : topicOf(this.setup, waits.group);
      // It stands only where it would be sent now.
      if ((entry?.on === true && entry.topic === row.topic) || this.held(row.topic)) {
        continue;
      }
      // Off, one try is all, but for a pause the server asks for: nothing keeps running then.
      const last = !this.setup.on;
      if ((await this.clear(row)) || (last && Date.now() >= this.pausedUntil)) {
        this.store.ntfyCleared(row.conversation);
      }
      return true;
    }
    for (const w of waiting.values()) {
      if (await this.tell(w)) {
        return true;
      }
    }
    return false;
  }

  // False when there is nothing to send now.
  private async tell(w: Waiting): Promise<boolean> {
    const entry = topicOf(this.setup, w.group);
    const row = this.store.ntfySent(w.conversation);
    if (entry === undefined || !entry.on || w.createdAt <= entry.since || (row !== null && w.id <= row.messageId)) {
      return false;
    }
    const due = Math.max(w.createdAt + GRACE_MS, row === null ? 0 : row.at + AGAIN_MS);
    if (Date.now() < due) {
      this.nextAt = Math.min(this.nextAt, due);
      return false;
    }
    // The row holds one topic: what still stands on another is cleared first.
    if (this.held(entry.topic) || (row !== null && row.topic !== '' && row.topic !== entry.topic)) {
      return false;
    }
    const message = { topic: entry.topic, sequence_id: 'murmur-' + String(w.conversation), ...(await this.text(w, entry.headline)) };
    if ((await this.publish(message)) === null) {
      this.store.ntfyNote(w.conversation, w.id, entry.topic, Date.now());
    }
    return true;
  }

  private async text(w: Waiting, headline: boolean): Promise<{ title: string; message: string; click?: string }> {
    if (!headline) {
      return { title: w.sender + ' asks you something', message: w.group === null ? 'murmur' : '@' + w.group };
    }
    const title = w.sender + (w.group === null ? '' : ' in @' + w.group);
    const message = clip(firstLine(w.body));
    try {
      const set = new Access(this.home).settings();
      const click = 'http://' + (set.host ?? (await this.host())) + ':' + String(set.port) + '/chat/t' + String(w.threadId) + '/m' + String(w.id);
      return { title, message, click };
    } catch {
      return { title, message };
    }
  }

  // Whether a pause holds the topic back; the timer then waits for its end. Off, only the server's own pause counts.
  private held(topic: string): boolean {
    const until = Math.max(this.pausedUntil, this.setup.on ? (this.pauses.get(topic)?.until ?? 0) : 0);
    if (Date.now() >= until) {
      return false;
    }
    this.nextAt = Math.min(this.nextAt, until);
    return true;
  }

  private publish(message: { topic: string } & Record<string, string>): Promise<string | null> {
    return this.request(message.topic, 'POST', '/', JSON.stringify(message));
  }

  // True once there is nothing left to clear: done, or refused for good.
  private async clear(row: Sent): Promise<boolean> {
    return (await this.request(row.topic, 'PUT', '/' + row.topic + '/murmur-' + String(row.conversation) + '/clear')) === null;
  }

  // Null on success, else the reason.
  private async request(topic: string, method: 'POST' | 'PUT', path: string, body?: string): Promise<string | null> {
    let res: Response;
    try {
      res = await fetch(this.setup.server + path, {
        method,
        headers: this.setup.token === null ? {} : { authorization: 'Bearer ' + this.setup.token },
        ...(body === undefined ? {} : { body }),
        // The token must not follow a redirect.
        redirect: 'manual',
        signal: AbortSignal.any([this.stopper.signal, AbortSignal.timeout(SEND_MS)]),
      });
      await res.body?.cancel();
    } catch {
      return this.stopper.signal.aborted ? UNREACHABLE : this.failed(topic, UNREACHABLE);
    }
    if (res.ok || (method === 'PUT' && res.status >= 400 && res.status < 500 && ![401, 403, 429].includes(res.status))) {
      this.pauses.delete(topic);
      return null;
    }
    if (res.status === 429) {
      this.pausedUntil = retryAt(res.headers.get('retry-after'));
      return TOO_MANY;
    }
    return this.failed(topic, refusal(res.status));
  }

  private failed(topic: string, reason: string): string {
    const failed = (this.pauses.get(topic)?.failed ?? 0) + 1;
    const until = Date.now() + Math.min(2 ** (failed - 1), PAUSE_MAX_MINUTES) * 60_000;
    this.pauses.set(topic, { failed, until, reason });
    return reason;
  }
}

// Retry-After in seconds, at least one and at most what a timer can wait, or the next local day.
function retryAt(header: string | null): number {
  if (header !== null && /^\d+$/.test(header)) {
    return Date.now() + Math.min(Math.max(Number(header), 1) * 1000, 2 ** 31 - 1);
  }
  const day = new Date();
  day.setHours(24, 0, 0, 0);
  return day.getTime();
}
