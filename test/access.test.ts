import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Access, DEFAULT_PORT, browserName } from '../src/access.js';

// Records how each file is written; the writing itself is real.
const written = vi.hoisted(() => [] as Array<[string, unknown]>);
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      written.push([String(args[0]), args[2]]);
      actual.writeFileSync(...args);
    },
  };
});

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
let home: string;
let t: number;
let access: Access;
const make = (wait?: (ms: number) => void): Access => new Access(home, { now: () => t, ...(wait === undefined ? {} : { wait }) });
const file = (): string => join(home, 'dashboard.json');
const signedIn = (): string => (access.signIn(access.typedCode().code, 'b') as { key: string }).key;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'murmur-access-'));
  t = Date.UTC(2026, 11, 22);
  access = make();
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('dashboard keys and codes', () => {
  it('starts with the defaults and keeps what is set', () => {
    expect(access.settings()).toEqual({ port: DEFAULT_PORT, host: null, sharing: false });
    access.set({ port: 8000, sharing: true });
    access.set({ host: 'studio.lan' });
    expect(make().settings()).toEqual({ port: 8000, host: 'studio.lan', sharing: true });
  });

  it('signs a browser in once per code, however the code is typed', () => {
    const { code } = access.typedCode();
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    const r = access.signIn(' ' + code.toLowerCase().replace('-', ' '), 'Safari on iPhone') as { key: string };
    expect(access.check(r.key)).toBe(access.browsers()[0]?.id);
    expect(access.browsers()[0]?.name).toBe('Safari on iPhone');
    expect(access.signIn(code, 'x')).toEqual({ error: 'wrong_code' });
  });

  it.each([
    ['typed', 10 * MIN, () => access.typedCode().code],
    ['link', MIN, () => access.linkCode()],
  ])('a %s code ends on time', (_name, life, code) => {
    const early = code();
    const late = code();
    t += life - 1;
    expect(access.signIn(early, 'x')).toHaveProperty('key');
    t += 1;
    expect(access.signIn(late, 'x')).toEqual({ error: 'wrong_code' });
  });

  it('never stores a key or a code in clear, and keeps the file private', () => {
    const { code } = access.typedCode();
    const link = access.linkCode();
    const key = signedIn();
    const text = readFileSync(file(), 'utf8');
    for (const secret of [code, code.replace('-', ''), link, key]) {
      expect(text).not.toContain(secret);
    }
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readdirSync(home)).toEqual(['dashboard.json']);
  });

  it('looks at ten wrong codes a second, and a flood neither gets in nor uses up a real code', () => {
    const { code } = access.typedCode();
    const seen = { wrong_code: 0, too_many_tries: 0 };
    for (let i = 0; i < 1000; i += 1) {
      seen[(access.signIn('AAAA-AAAA', 'x') as { error: 'wrong_code' | 'too_many_tries' }).error] += 1;
    }
    expect(seen).toEqual({ wrong_code: 10, too_many_tries: 990 });
    expect(access.signIn(code, 'x')).toEqual({ error: 'too_many_tries' });
    t += 1000;
    expect(access.signIn(code, 'x')).toHaveProperty('key');
  });

  it('still signs in with a link code during a flood', () => {
    const link = access.linkCode();
    for (let i = 0; i < 20; i += 1) {
      access.signIn('AAAA-AAAA', 'x');
    }
    expect(access.signIn('0'.repeat(64), 'x')).toEqual({ error: 'wrong_code' });
    expect(access.signIn(link, 'x')).toHaveProperty('key');
  });

  it('sees what another process wrote', () => {
    const other = make();
    const key = (access.signIn(other.typedCode().code, 'x') as { key: string }).key;
    const id = other.check(key) as string;
    expect(other.signOut(id)).toBe(true);
    expect(other.signOut(id)).toBe(false);
    expect(access.check(key)).toBeNull();
  });

  it('does not bring back a key signed out while its last use was being written', () => {
    const key = signedIn();
    const id = access.check(key) as string;
    t += 61 * MIN;
    writeFileSync(file() + '.lock', '');
    const slow = make(() => {
      rmSync(file() + '.lock');
      access.signOut(id);
    });
    expect(slow.check(key)).toBeNull();
    expect(access.browsers()).toEqual([]);
  });

  it('lets a code be used once even when two processes try it together', () => {
    const { code } = access.typedCode();
    writeFileSync(file() + '.lock', '');
    const slow = make(() => {
      rmSync(file() + '.lock');
      access.signIn(code, 'first');
    });
    expect(slow.signIn(code, 'second')).toEqual({ error: 'wrong_code' });
    expect(access.browsers().map((b) => b.name)).toEqual(['first']);
  });

  it.each([
    ['another process releases it', 3],
    ['a crash left it', 100],
  ])('waits for a lock, and goes on once %s', (_name, waits) => {
    const lock = file() + '.lock';
    writeFileSync(lock, '');
    const wait = vi.fn(() => {
      if (waits < 100 && wait.mock.calls.length === waits) {
        rmSync(lock);
      }
    });
    make(wait).set({ port: 8001 });
    expect(wait).toHaveBeenCalledTimes(waits);
    expect(access.settings().port).toBe(8001);
  });

  it('counts its tries again when the lock changes hands', () => {
    const lock = file() + '.lock';
    writeFileSync(lock, '');
    const wait = vi.fn(() => {
      if (wait.mock.calls.length === 60) {
        utimesSync(lock, new Date(1000), new Date(1000));
      }
    });
    make(wait).set({ port: 8001 });
    expect(wait).toHaveBeenCalledTimes(160);
  });

  it('leaves a lock that changed hands during its last wait', () => {
    const lock = file() + '.lock';
    writeFileSync(lock, '');
    const wait = vi.fn(() => {
      if (wait.mock.calls.length === 100) {
        utimesSync(lock, new Date(1000), new Date(1000));
      }
    });
    make(wait).set({ port: 8001 });
    expect(wait).toHaveBeenCalledTimes(200);
  });

  it('has the new file on disk before it takes the place of the old one', () => {
    written.length = 0;
    access.set({ port: 8001 });
    expect(written.find(([path]) => path === file() + '.tmp')?.[1]).toMatchObject({ flush: true });
  });

  it.each([
    ['"false"', false],
    ['"yes"', false],
    ['1', false],
    ['true', true],
  ])('takes sharing %s as %s', (value, on) => {
    writeFileSync(file(), '{"sharing":' + value + '}');
    expect(access.settings().sharing).toBe(on);
  });

  it('waits for real between tries when no clock is given', () => {
    writeFileSync(file() + '.lock', '');
    const spy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    const real = new Access(home);
    real.set({ port: 8002 });
    expect(spy).toHaveBeenCalledTimes(100);
    spy.mockRestore();
    expect(real.settings().port).toBe(8002);
  });

  it('keeps a key while it is used and drops it after 30 days without', () => {
    const key = signedIn();
    for (let i = 0; i < 2; i += 1) {
      t += 29 * DAY;
      expect(access.check(key)).not.toBeNull();
    }
    t += 30 * DAY;
    expect(access.check(key)).toBeNull();
    expect(access.browsers()).toEqual([]);
  });

  it('lists the newest use first', () => {
    signedIn();
    t += MIN;
    const second = signedIn();
    expect(access.browsers()[0]?.id).toBe(access.check(second));
    expect(access.browsers()).toHaveLength(2);
  });

  it('writes the last use at most once an hour', () => {
    const key = signedIn();
    const before = readFileSync(file(), 'utf8');
    t += 59 * MIN;
    access.check(key);
    expect(readFileSync(file(), 'utf8')).toBe(before);
    t += 2 * MIN;
    access.check(key);
    expect(access.browsers()[0]?.usedAt).toBe(t);
  });

  it.each(['{', '[]', 'null', '{"port":"8000"}', '{"host":5}', '{"keys":null}', '{"codes":{}}', '{"seenAt":"1"}', '{"since":false}'])('refuses a file holding %j and leaves it alone', (text) => {
    writeFileSync(file(), text);
    expect(() => access.settings()).toThrow(file());
    expect(() => access.typedCode()).toThrow(file());
    expect(readFileSync(file(), 'utf8')).toBe(text);
    expect(existsSync(file() + '.lock')).toBe(false);
  });

  it('ends a visit after ten minutes without one, and says when the last one was', () => {
    expect(access.visit()).toBeNull();
    t += 9 * MIN;
    expect(access.visit()).toBeNull();
    const seen = t;
    t += 11 * MIN;
    expect(access.visit()).toBe(seen);
    t += MIN;
    expect(make().visit()).toBe(seen);
  });

  it('takes a file from the version before visits as a good one', () => {
    writeFileSync(file(), JSON.stringify({ port: 8000, host: null, sharing: false, keys: [], codes: [] }));
    expect(access.visit()).toBeNull();
    expect(access.settings().port).toBe(8000);
  });

  it('passes on a failure to read or lock the file', () => {
    writeFileSync(join(home, 'plain'), '');
    const broken = new Access(join(home, 'plain'), { now: () => t });
    expect(() => broken.settings()).toThrow('ENOTDIR');
    expect(() => broken.set({ port: 1 })).toThrow();
    chmodSync(home, 0o500);
    expect(() => access.set({ port: 1 })).toThrow('EACCES');
    chmodSync(home, 0o700);
  });

  it('writes a forwarding page only the owner can read, and removes it', () => {
    const path = access.forwardPage('http://studio.lan:7787');
    const html = readFileSync(path, 'utf8');
    const code = /url=http:\/\/studio\.lan:7787\/#code=([0-9a-f]{64})"/.exec(html)?.[1] as string;
    expect(html).toContain('content="no-referrer"');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(access.signIn(code, 'x')).toHaveProperty('key');
    expect(existsSync(path)).toBe(false);
    // The page is already gone when another link code is used.
    expect(access.signIn(access.linkCode(), 'x')).toHaveProperty('key');
  });

  it('sweeps the forwarding page once it is a minute old', () => {
    access.sweep();
    const path = access.forwardPage('http://localhost:1');
    const age = (ms: number): void => {
      const at = new Date(Date.now() - ms);
      utimesSync(path, at, at);
      access.sweep();
    };
    age(59_000);
    expect(existsSync(path)).toBe(true);
    age(61_000);
    expect(existsSync(path)).toBe(false);
  });

  it.each([
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0', 'Edge on Mac'],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 OPR/120.0', 'Opera on Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
    ['Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) FxiOS/140 Mobile Safari/605', 'Firefox on iPad'],
    ['Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/140 Mobile Safari/604', 'Chrome on iPhone'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604', 'Safari on iPhone'],
    ['curl/8.7.1', 'Browser'],
    [undefined, 'Browser'],
  ])('names a browser from %s', (ua, name) => {
    expect(browserName(ua)).toBe(name);
  });
});
