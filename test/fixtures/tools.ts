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
  const log = join(dir, name + '.calls');
  scriptTool(dir, name, `const fs = require('fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
const say = (...lines) => process.stdout.write(lines.map((l) => typeof l === 'string' ? l : JSON.stringify(l)).join('\\n') + '\\n');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), env: process.env, input }) + '\\n');
${body}`);
  return { calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Call) : []) };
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

// Lets a tool's time run out only once ready says so: how long it takes to start depends on the computer.
// The caller faked the timers before it started the tool.
export async function runOut(ready: () => boolean, ms: number): Promise<void> {
  while (!ready()) await new Promise((go) => setImmediate(go));
  vi.advanceTimersByTime(ms);
  vi.useRealTimers();
}
