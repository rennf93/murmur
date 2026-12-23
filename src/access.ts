import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MurmurError } from './protocol.js';

// dashboard.json: the dashboard's settings, keys and codes. The command line
// and the running server both work on it, so nothing is cached: every read
// goes to the file, and every change is made under a lock and renamed into
// place. Keys and codes are stored as SHA-256 only.

export const DEFAULT_PORT = 7787;

export interface Browser {
  id: string;
  name: string;
  createdAt: number;
  usedAt: number;
}

interface Data {
  port: number;
  host: string | null;
  sharing: boolean;
  keys: Array<Browser & { hash: string }>;
  codes: Array<{ hash: string; expiresAt: number }>;
  // The owner's last look at the page, and where the visit before this one ended.
  seenAt: number | null;
  since: number | null;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TYPED_MS = 10 * 60_000;
const LINK_MS = 60_000;
const VISIT_GAP_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;
const IDLE_MS = 30 * 24 * HOUR_MS;
const TRIES_PER_SECOND = 10;
const LOCK_WAIT_MS = 20;
const LOCK_TRIES = 100;
const LINK_CODE = /^[0-9a-f]{64}$/;

const identity = (path: string): string => {
  const stat = statSync(path, { throwIfNoEntry: false });
  return String(stat?.ino) + ':' + String(stat?.mtimeMs);
};

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function block(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Its message holds the file's path, which only the command line may show.
export class DamagedFile extends MurmurError {}

export class Access {
  private readonly file: string;
  private readonly page: string;
  private readonly now: () => number;
  private readonly wait: (ms: number) => void;
  private second = 0;
  private wrong = 0;

  constructor(private readonly home: string, opts: { now?: () => number; wait?: (ms: number) => void } = {}) {
    this.file = join(home, 'dashboard.json');
    this.page = join(home, 'open.html');
    this.now = opts.now ?? Date.now;
    this.wait = opts.wait ?? block;
  }

  settings(): { port: number; host: string | null; sharing: boolean } {
    const { port, host, sharing } = this.read();
    return { port, host, sharing };
  }

  set(patch: { port?: number; host?: string | null; sharing?: boolean }): void {
    this.update((d) => {
      Object.assign(d, patch);
    });
  }

  // For typing, as K7QX-M2PD; 10 minutes.
  typedCode(): { code: string; expiresAt: number } {
    const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    return { code: raw.slice(0, 4) + '-' + raw.slice(4), expiresAt: this.addCode(raw, TYPED_MS) };
  }

  // For the forwarding page: 64 hex characters, 1 minute.
  linkCode(): string {
    const code = randomBytes(32).toString('hex');
    this.addCode(code, LINK_MS);
    return code;
  }

  signIn(code: string, browser: string): { key: string } | { error: 'wrong_code' | 'too_many_tries' } {
    const link = LINK_CODE.test(code);
    const second = Math.floor(this.now() / 1000);
    if (second !== this.second) {
      this.second = second;
      this.wrong = 0;
    }
    // Only typed codes are limited: nobody can guess a link code.
    if (!link && this.wrong >= TRIES_PER_SECOND) {
      return { error: 'too_many_tries' };
    }
    const hash = sha(link ? code : code.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const open = (d: Data): boolean => d.codes.some((c) => c.hash === hash && c.expiresAt > this.now());
    const key = randomBytes(32).toString('hex');
    // Looked up before locking, so a wrong code never writes.
    const signed =
      open(this.read()) &&
      this.update((d) => {
        if (!open(d)) {
          return false;
        }
        d.codes = d.codes.filter((c) => c.hash !== hash);
        const at = this.now();
        d.keys.push({ id: randomBytes(8).toString('hex'), hash: sha(key), name: browser, createdAt: at, usedAt: at });
        return true;
      });
    if (!signed) {
      if (!link) {
        this.wrong += 1;
      }
      return { error: 'wrong_code' };
    }
    if (link && this.pageText().includes(code)) {
      rmSync(this.page, { force: true });
    }
    return { key };
  }

  // The browser's id, or null. Writes the last use at most once an hour.
  check(key: string): string | null {
    const hash = sha(key);
    const find = (d: Data): Data['keys'][number] | undefined => d.keys.find((k) => k.hash === hash && this.live(k));
    const found = find(this.read());
    if (found === undefined) {
      return null;
    }
    if (this.now() - found.usedAt <= HOUR_MS) {
      return found.id;
    }
    // Looked up again under the lock: a key signed out meanwhile stays out.
    return this.update((d) => {
      const k = find(d);
      if (k === undefined) {
        return null;
      }
      k.usedAt = this.now();
      return k.id;
    });
  }

  // Newest use first.
  browsers(): Browser[] {
    return this.read()
      .keys.filter((k) => this.live(k))
      .map(({ id, name, createdAt, usedAt }) => ({ id, name, createdAt, usedAt }))
      .sort((a, b) => b.usedAt - a.usedAt);
  }

  signOut(id: string): boolean {
    return this.update((d) => {
      const before = d.keys.length;
      d.keys = d.keys.filter((k) => k.id !== id);
      return d.keys.length < before;
    });
  }

  // A visit ends after ten minutes without one. Returns when the one before
  // this ended, null on the first.
  visit(): number | null {
    return this.update((d) => {
      const at = this.now();
      if (d.seenAt !== null && at - d.seenAt > VISIT_GAP_MS) {
        d.since = d.seenAt;
      }
      d.seenAt = at;
      return d.since;
    });
  }

  // Writes the page that carries a one-time code to the browser, so the code
  // never appears on a command line. Returns its path.
  forwardPage(address: string): string {
    const code = this.linkCode();
    rmSync(this.page, { force: true });
    writeFileSync(
      this.page,
      '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
        '<meta http-equiv="refresh" content="0;url=' + address + '/#code=' + code + '"><title>murmur</title><p>Opening murmur\n',
      { mode: 0o600, flag: 'wx' },
    );
    return this.page;
  }

  // Removes the forwarding page once its code has ended.
  sweep(): void {
    const stat = statSync(this.page, { throwIfNoEntry: false });
    if (stat !== undefined && Date.now() - stat.mtimeMs >= LINK_MS) {
      rmSync(this.page, { force: true });
    }
  }

  removePage(): void {
    rmSync(this.page, { force: true });
  }

  private pageText(): string {
    try {
      return readFileSync(this.page, 'utf8');
    } catch {
      return '';
    }
  }

  private live(k: Browser): boolean {
    return this.now() - k.usedAt < IDLE_MS;
  }

  private addCode(code: string, ms: number): number {
    const expiresAt = this.now() + ms;
    this.update((d) => {
      d.codes.push({ hash: sha(code), expiresAt });
    });
    return expiresAt;
  }

  private read(): Data {
    const empty: Data = { port: DEFAULT_PORT, host: null, sharing: false, keys: [], codes: [], seenAt: null, since: null };
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        return empty;
      }
      throw e;
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Reported below.
    }
    const bad = new DamagedFile('bad_request', this.file + ' is not a JSON object; fix or delete it');
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw bad;
    }
    const d: Data = { ...empty, ...parsed };
    const time = (v: unknown): boolean => v === null || typeof v === 'number';
    if (typeof d.port !== 'number' || (d.host !== null && typeof d.host !== 'string') || !Array.isArray(d.keys) || !Array.isArray(d.codes) || !time(d.seenAt) || !time(d.since)) {
      throw bad;
    }
    // Only true itself turns sharing on: a hand-written "false" must not.
    return { ...d, sharing: d.sharing === true };
  }

  private update<T>(change: (d: Data) => T): T {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const lock = this.file + '.lock';
    this.lock(lock);
    try {
      const d = this.read();
      d.codes = d.codes.filter((c) => c.expiresAt > this.now());
      d.keys = d.keys.filter((k) => this.live(k));
      const result = change(d);
      const tmp = this.file + '.tmp';
      rmSync(tmp, { force: true });
      writeFileSync(tmp, JSON.stringify(d), { mode: 0o600, flush: true });
      renameSync(tmp, this.file);
      return result;
    } finally {
      rmSync(lock, { force: true });
    }
  }

  private lock(path: string): void {
    let held = '';
    let tries = 0;
    for (;;) {
      try {
        writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw e;
        }
      }
      // Tries are counted per lock file: a new holder has not crashed.
      const seen = identity(path);
      tries = seen === held ? tries + 1 : 1;
      held = seen;
      this.wait(LOCK_WAIT_MS);
      if (tries >= LOCK_TRIES && identity(path) === seen) {
        rmSync(path, { force: true });
      }
    }
  }
}

export function browserName(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const first = (table: Array<[RegExp, string]>): string | undefined => table.find(([re]) => re.test(ua))?.[1];
  const browser =
    first([[/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/Firefox\/|FxiOS\//, 'Firefox'], [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari']]) ??
    'Browser';
  const system = first([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Mac/, 'Mac'], [/Windows/, 'Windows'], [/Linux/, 'Linux']]);
  return system === undefined ? browser : browser + ' on ' + system;
}
