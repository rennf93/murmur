import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';

export interface Call {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  input: string;
}

// A program for a PATH of the test's own.
export function scriptTool(dir: string, name: string, body: string): void {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}\n`);
  chmodSync(file, 0o755);
}

// A stand-in for a command line tool: a small script that notes each call and then runs `body`, which has args, input and say().
export function fakeTool(dir: string, name: string, body: string): { calls: () => Call[] } {
  const log = join(dir, name.replace(/-node$/, '') + '.calls');
  scriptTool(dir, name, `const fs = require('fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
const say = (...lines) => process.stdout.write(lines.map((l) => typeof l === 'string' ? l : JSON.stringify(l)).join('\\n') + '\\n');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), env: process.env, input }) + '\\n');
${body}`);
  // A line without its end is still being written.
  return { calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line) as Call) : []) };
}

// Real git, without the machine's own settings.
export function git(dir: string, args: string[], input = '', env: NodeJS.ProcessEnv = {}): string {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    input,
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.com', ...env },
  }).trim();
}

export function newRepo(dir: string, origin?: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  if (origin !== undefined) git(dir, ['remote', 'add', 'origin', origin]);
}

// A commit that adds these files; returns its sha.
export function commit(dir: string, message: string, files: string[] = [], at?: string): string {
  for (const file of files) writeFileSync(join(dir, file), message);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-F', '-'], message, at === undefined ? {} : { GIT_COMMITTER_DATE: at });
  return git(dir, ['rev-parse', 'HEAD']);
}

// A checkpoint as Entire 0.14 stores it: a ref to a commit that holds these files.
export function checkpointRef(dir: string, id: string, files: Record<string, string>): void {
  const tree = (entries: Record<string, string>): string => {
    const folders = new Map<string, Record<string, string>>();
    const lines: string[] = [];
    for (const [path, content] of Object.entries(entries)) {
      const [first = '', ...rest] = path.split('/');
      if (rest.length === 0) lines.push('100644 blob ' + git(dir, ['hash-object', '-w', '--stdin'], content) + '\t' + first);
      else folders.set(first, { ...folders.get(first), [rest.join('/')]: content });
    }
    for (const [name, inner] of folders) lines.push('040000 tree ' + tree(inner) + '\t' + name);
    return git(dir, ['mktree'], lines.join('\n') + '\n');
  };
  const made = git(dir, ['commit-tree', tree(files), '-F', '-'], 'Checkpoint: ' + id + '\n\nEntire-Checkpoint: ' + id);
  git(dir, ['update-ref', 'refs/entire/checkpoints/' + id.slice(-2).toLowerCase() + '/' + id, made]);
}

export const textOf = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');

// Waits for what a process of its own does. How long that takes depends on the computer, so the minute only ends a wait for nothing.
export const fromChild = <T>(check: () => T): Promise<T> => vi.waitFor(check, { interval: 5, timeout: 60_000 });

// Lets a tool's time run out only once ready says so: how long it takes to start depends on the computer.
// The caller faked the timers before it started the tool.
export async function runOut(ready: () => boolean, ms: number): Promise<void> {
  while (!ready()) await new Promise((go) => setImmediate(go));
  vi.advanceTimersByTime(ms);
  vi.useRealTimers();
}

// Entire 0.14.1 as far as murmur meets it. FAIL or HANG name a command ('configure --force') that does its work and then fails or
// never ends, SKIP leaves the Git hooks out, DROP has enable lose push_sessions,
// LOSE names a repository whose committed settings lose it at the next version call, LEAVE puts a file of another's into .entire/.
export function fakeEntire(bin: string): { calls: () => Call[] } {
  const stand = fakeTool(bin, 'entire-node', `const path = require('path');
const cmd = args.join(' ');
const is = (name) => cmd.startsWith(name);
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const write = (f, text, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); if (mode) fs.chmodSync(f, mode); };
const local = '.entire/settings.local.json';
const gitDir = () => fs.statSync('.git').isFile() ? fs.readFileSync('.git', 'utf8').slice(8).trim() : '.git';
const hooks = () => {
  if (process.env.SKIP) return;
  for (const name of ['commit-msg', 'post-commit', 'post-rewrite', 'pre-push', 'prepare-commit-msg']) {
    const file = gitDir() + '/hooks/' + name;
    if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes('entire hooks git')) fs.renameSync(file, file + '.pre-entire');
    write(file, '#!/bin/sh\\nentire hooks git ' + name + '\\nif [ -x "$0.pre-entire" ]; then "$0.pre-entire"; fi\\n', 0o755);
  }
};
if (is('version')) {
  say('Entire CLI 0.14.1');
  const committed = process.env.LOSE + '/.entire/settings.json';
  if (process.env.LOSE && fs.existsSync(committed)) write(committed, '{"enabled":true}');
}
if (is('configure --checkpoint-push-policy manual')) {
  write(gitDir() + '/entire/checkpoint-push-policy', 'manual\\n');
  write(gitDir() + '/entire/checkpoint-push-policy.lock', '');
}
if (is('configure --force')) { write(local, JSON.stringify(read(local), null, 4)); hooks(); }
if (is('enable --project')) {
  const was = read(local);
  if (process.env.DROP) delete was.strategy_options;
  write(local, JSON.stringify(was, null, 4));
  write('.entire/settings.json', JSON.stringify({ enabled: true }));
  write('.entire/.gitignore', 'logs/\\ntmp/\\n');
  const claude = read('.claude/settings.json');
  claude.hooks = { ...claude.hooks, Stop: [...(claude.hooks?.Stop ?? []), { hooks: [{ type: 'command', command: 'entire hooks claude-code stop' }] }] };
  claude.permissions = { ...claude.permissions, deny: [...(claude.permissions?.deny ?? []), 'Read(./.entire/metadata/**)'] };
  write('.claude/settings.json', JSON.stringify(claude));
  hooks();
}
// What waits is in a file of the repository's, as the test wrote it. PUSH says how each upload ends, or what is answered instead.
if (is('checkpoint list')) process.stdout.write(fs.readFileSync(gitDir() + '/outgoing.json', 'utf8'));
if (is('checkpoint push')) {
  const status = process.env.PUSH || 'uploaded';
  if (status.startsWith('{') || status === 'junk') say(status);
  else say({ results: args.slice(2, -1).map(() => ({ status })) });
}
if (is('redaction-config') && process.env.HOME) {
  if (fs.readFileSync(process.env.HOME + '/.config/entire/settings.json', 'utf8').includes('refused')) process.exit(1);
}
if (process.env.LEAVE && is('configure')) write('.entire/notes.txt', 'x');
if (process.env.FAIL && is(process.env.FAIL)) { process.stderr.write('it broke\\n'); process.exit(1); }
if (process.env.MUTE && is(process.env.MUTE)) process.exit(3);
if (process.env.HANG && is(process.env.HANG)) { write(process.env.HOME + '/hanging', ''); setInterval(() => {}, 1000); }`);
  // The version alone is answered in shell, and not noted: it is asked often and starting node is slow.
  writeFileSync(join(bin, 'entire'), `#!/bin/sh
[ "$*" = version ] && [ -z "$LOSE$FAIL$MUTE$HANG" ] && { echo 'Entire CLI 0.14.1'; exit 0; }
exec '${process.execPath}' '${join(bin, 'entire-node')}' "$@"
`);
  chmodSync(join(bin, 'entire'), 0o755);
  return stand;
}

// A git that answers ls-remote as hosts do, by the name of the repository; all else is real git. Each question goes into `log`.
// All in shell: starting node for every call of git makes tests slow.
export function fakeHosts(dir: string, realGit: string, log: string): void {
  writeFileSync(join(dir, 'git'), `#!/bin/sh
case " $* " in *" ls-remote "*) ;; *) exec '${realGit}' "$@";; esac
{ for a; do printf 'arg %s\\n' "$a"; done; /usr/bin/env; echo end; } >> '${log}'
while [ $# -gt 2 ]; do shift; done
url=$1
no() { echo "$1" >&2; exit 128; }
case $url in *open*) exit 0;; *nohost*) no 'fatal: Could not resolve host';; esac
if [ "$GIT_ALLOW_PROTOCOL" = https ]; then
  case $url in *denied*) no 'fatal: Authentication failed';; *) no "fatal: could not read Username for 'https://x'";; esac
fi
case $url in *gone*|https*sshonly*) no 'fatal: not found';; esac
`);
  chmodSync(join(dir, 'git'), 0o755);
}

// What that git was asked: the arguments and the environment of each question.
export const askedOf = (log: string): Array<{ args: string[]; env: Record<string, string> }> =>
  textOf(log).split('\nend\n').filter(Boolean).map((call) => {
    const all = call.split('\n');
    return {
      args: all.filter((l) => l.startsWith('arg ')).map((l) => l.slice(4)),
      env: Object.fromEntries(all.filter((l) => !l.startsWith('arg ')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])),
    };
  });
