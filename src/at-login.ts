import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// The login service that runs `murmur dashboard --no-open`. Only its file is
// written: launchd and systemd read it at the next login.

export interface LoginService {
  path: string;
  on(): boolean;
  set(on: boolean): void;
}

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A systemd value in double quotes; % starts a specifier there.
const quoted = (s: string): string => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%') + '"';

function plist(args: string[], env: Array<[string, string]>): string {
  const vars = env.map(([name, value]) => '<key>' + name + '</key><string>' + xml(value) + '</string>').join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>\n' +
    '<key>Label</key><string>com.murmur.dashboard</string>\n' +
    '<key>ProgramArguments</key><array>' +
    args.map((a) => '<string>' + xml(a) + '</string>').join('') +
    '</array>\n' +
    (vars === '' ? '' : '<key>EnvironmentVariables</key><dict>' + vars + '</dict>\n') +
    '<key>RunAtLoad</key><true/>\n' +
    '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n' +
    '<key>ThrottleInterval</key><integer>30</integer>\n' +
    '</dict></plist>\n'
  );
}

// KillMode=process: by default systemd would also kill the broker the
// dashboard started, and every session on the machine would lose murmur.
function unit(args: string[], env: Array<[string, string]>): string {
  return [
    '[Unit]',
    'Description=murmur dashboard',
    '',
    '[Service]',
    // $ starts a variable in ExecStart only.
    'ExecStart=' + args.map((a) => quoted(a).replace(/\$/g, '$$$$')).join(' '),
    ...env.map(([name, value]) => 'Environment=' + quoted(name + '=' + value)),
    'Restart=on-failure',
    'RestartSec=30',
    'KillMode=process',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

export function loginService(
  o: { platform?: NodeJS.Platform; userHome?: string; configHome?: string; murmurHome?: string | undefined; node?: string; bin?: string } = {},
): LoginService | null {
  const platform = o.platform ?? process.platform;
  if (platform !== 'darwin' && platform !== 'linux') {
    return null;
  }
  const userHome = o.userHome ?? homedir();
  const units = join(o.configHome ?? process.env.XDG_CONFIG_HOME ?? join(userHome, '.config'), 'systemd', 'user');
  const path =
    platform === 'darwin' ? join(userHome, 'Library', 'LaunchAgents', 'com.murmur.dashboard.plist') : join(units, 'murmur-dashboard.service');
  // What `systemctl --user enable` would make.
  const link = platform === 'linux' ? join(units, 'default.target.wants', 'murmur-dashboard.service') : null;
  const args = [o.node ?? process.execPath, o.bin ?? (process.argv[1] as string), 'dashboard', '--no-open'];
  const home = o.murmurHome ?? process.env.MURMUR_HOME;
  // The service starts in another folder, where a relative path is another home.
  const murmurHome = home === undefined ? undefined : resolve(home);
  return {
    path,
    on: () => existsSync(link ?? path),
    set: (on) => {
      if (link !== null) {
        rmSync(link, { force: true });
      }
      rmSync(path, { force: true });
      if (!on) {
        return;
      }
      mkdirSync(dirname(path), { recursive: true });
      // PATH as it is now: a login service starts with a bare one, and the
      // broker it starts would not find the programs it wakes sessions with.
      const env = Object.entries({ MURMUR_HOME: murmurHome, PATH: process.env.PATH }).filter((e): e is [string, string] => e[1] !== undefined);
      writeFileSync(path, (platform === 'darwin' ? plist : unit)(args, env));
      if (link !== null) {
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(path, link);
      }
    },
  };
}
