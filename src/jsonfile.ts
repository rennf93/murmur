import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { MurmurError } from './protocol.js';

// A settings file in the murmur home, mode 0600, that more than one process
// writes: every change is made under a lock and renamed into place.

const LOCK_WAIT_MS = 20;
const LOCK_TRIES = 100;

// Its message holds the file's path, which only the command line may show.
export class DamagedFile extends MurmurError {}

export const damaged = (file: string): DamagedFile => new DamagedFile('bad_request', file + ' is not a JSON object; fix or delete it');

export function block(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Null when there is no file.
export function readObject(file: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw e;
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Reported below.
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw damaged(file);
  }
  return parsed as Record<string, unknown>;
}

// make reads under the lock and gives what to write and what to return.
export function replaceFile<T>(home: string, file: string, wait: (ms: number) => void, make: () => [unknown, T]): T {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const lock = file + '.lock';
  take(lock, wait);
  try {
    const [data, result] = make();
    const tmp = file + '.tmp';
    rmSync(tmp, { force: true });
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flush: true });
    renameSync(tmp, file);
    return result;
  } finally {
    rmSync(lock, { force: true });
  }
}

const identity = (path: string): string => {
  const stat = statSync(path, { throwIfNoEntry: false });
  return String(stat?.ino) + ':' + String(stat?.mtimeMs);
};

function take(path: string, wait: (ms: number) => void): void {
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
    wait(LOCK_WAIT_MS);
    if (tries >= LOCK_TRIES && identity(path) === seen) {
      rmSync(path, { force: true });
    }
  }
}
