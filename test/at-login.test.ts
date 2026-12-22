import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loginService } from '../src/at-login.js';
import type { LoginService } from '../src/at-login.js';

let home: string;
const service = (platform: NodeJS.Platform, o: Parameters<typeof loginService>[0] = {}): LoginService =>
  loginService({
    platform,
    userHome: home,
    configHome: join(home, '.config'),
    murmurHome: join(home, 'bus'),
    node: '/opt/node/bin/node',
    bin: '/opt/murmur/bin/murmur.js',
    ...o,
  }) as LoginService;
const files = (): string[] => readdirSync(home, { recursive: true, encoding: 'utf8' }).filter((f) => /murmur/.test(f));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'murmur-login-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe('start with the computer', () => {
  it.each(['darwin', 'linux'] as const)('on %s turns on, says so, and leaves nothing behind when off', (platform) => {
    const s = service(platform);
    s.set(false);
    expect(s.on()).toBe(false);
    s.set(true);
    s.set(true);
    expect(s.on()).toBe(true);
    s.set(false);
    expect(s.on()).toBe(false);
    expect(files()).toEqual([]);
  });

  it('writes a plist macOS accepts, with awkward paths intact', () => {
    const s = service('darwin', { node: '/a b/node', bin: '/x&y/<murmur>.js' });
    s.set(true);
    expect(s.path).toBe(join(home, 'Library', 'LaunchAgents', 'com.murmur.dashboard.plist'));
    const text = readFileSync(s.path, 'utf8');
    for (const part of [
      '<string>/a b/node</string>',
      '<string>/x&amp;y/&lt;murmur&gt;.js</string>',
      '<string>dashboard</string>',
      '<string>--no-open</string>',
      '<key>RunAtLoad</key><true/>',
      '<key>SuccessfulExit</key><false/>',
      '<key>ThrottleInterval</key><integer>30</integer>',
    ]) {
      expect(text).toContain(part);
    }
  });

  it.skipIf(process.platform !== 'darwin')('writes a plist that plutil accepts', () => {
    const s = service('darwin', { bin: '/x&y/<murmur>.js' });
    s.set(true);
    expect(() => execFileSync('plutil', ['-lint', s.path])).not.toThrow();
  });

  it('keeps the broker alive when the Linux service stops', () => {
    const s = service('linux', { node: '/a "b"/node', bin: '/p%q/$x\\y.js', murmurHome: '/h $%' });
    s.set(true);
    const text = readFileSync(s.path, 'utf8');
    for (const line of [
      'ExecStart="/a \\"b\\"/node" "/p%%q/$$x\\\\y.js" "dashboard" "--no-open"',
      'Environment="MURMUR_HOME=/h $%%"',
      'Restart=on-failure',
      'RestartSec=30',
      'KillMode=process',
      'WantedBy=default.target',
    ]) {
      expect(text.split('\n')).toContain(line);
    }
    const link = join(home, '.config', 'systemd', 'user', 'default.target.wants', 'murmur-dashboard.service');
    expect(realpathSync(link)).toBe(realpathSync(s.path));
  });

  it.each(['darwin', 'linux'] as const)('on %s passes MURMUR_HOME on only when it is set', (platform) => {
    const written = (): string => {
      const s = service(platform, { murmurHome: undefined });
      s.set(true);
      return readFileSync(s.path, 'utf8');
    };
    vi.stubEnv('MURMUR_HOME', undefined);
    expect(written()).not.toContain('MURMUR_HOME');
    vi.stubEnv('MURMUR_HOME', '/srv/bus');
    expect(written()).toContain('/srv/bus');
  });

  it.each(['darwin', 'linux'] as const)('on %s writes a relative MURMUR_HOME out in full', (platform) => {
    const s = service(platform, { murmurHome: 'rel/bus' });
    s.set(true);
    expect(readFileSync(s.path, 'utf8')).toContain(resolve('rel/bus'));
  });

  const searched = '/a b:/p%q:/$x:/m&n:/"q"';
  it.each([
    ['darwin', '<key>PATH</key><string>/a b:/p%q:/$x:/m&amp;n:/"q"</string>'],
    ['linux', 'Environment="PATH=/a b:/p%%q:/$x:/m&n:/\\"q\\""'],
  ] as const)('on %s keeps the PATH it was turned on with', (platform, written) => {
    const s = service(platform);
    vi.stubEnv('PATH', searched);
    s.set(true);
    expect(readFileSync(s.path, 'utf8')).toContain(written);
    vi.stubEnv('PATH', undefined);
    s.set(true);
    expect(readFileSync(s.path, 'utf8')).not.toContain('PATH');
    vi.stubEnv('MURMUR_HOME', undefined);
    const bare = service(platform, { murmurHome: undefined });
    bare.set(true);
    expect(readFileSync(bare.path, 'utf8')).not.toContain('Environment');
  });

  it('reads the system it runs on when told nothing', () => {
    vi.stubEnv('XDG_CONFIG_HOME', join(home, 'xdg'));
    expect(loginService({ platform: 'linux' })?.path).toBe(join(home, 'xdg', 'systemd', 'user', 'murmur-dashboard.service'));
    vi.stubEnv('XDG_CONFIG_HOME', undefined);
    expect(loginService({ platform: 'linux' })?.path).toBe(join(homedir(), '.config', 'systemd', 'user', 'murmur-dashboard.service'));
    expect(loginService()?.path ?? '').toContain(process.platform === 'win32' ? '' : homedir());
  });

  it('has none on other systems', () => {
    expect(loginService({ platform: 'win32' })).toBeNull();
    expect(existsSync(join(home, '.config'))).toBe(false);
  });
});
