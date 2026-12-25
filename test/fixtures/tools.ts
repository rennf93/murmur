import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Call {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  input: string;
}

// A stand-in for a command line tool: a small script that notes each call and then runs `body`, which has args, input and say().
export function fakeTool(dir: string, name: string, body: string): { calls: () => Call[] } {
  const log = join(dir, name + '.calls');
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
const say = (...lines) => process.stdout.write(lines.map((l) => typeof l === 'string' ? l : JSON.stringify(l)).join('\\n') + '\\n');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), env: process.env, input }) + '\\n');
${body}
`);
  chmodSync(file, 0o755);
  return { calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Call) : []) };
}
