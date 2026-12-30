// Asks Entire through its own command, with the login that is there: murmur holds no key of it.

import { homedir } from 'node:os';
import { clean, findTool, oneLine, runTool } from './models.js';
import type { Run, ToolOptions } from './models.js';

const LIMIT_MS = 10_000;
const SAID_MAX = 300;
const ANSWER_BYTES = 8 * 1024 * 1024;

export const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const FACT = /^fact:[0-9a-f]{24}$/;
export const COMMIT = /^[0-9a-f]{40}$/;
// A repository may begin with a dot, as .github does.
export const OWNER_REPO = /^(?!\.)[\w.-]+\/(?!\.\.?$)[\w.-]+$/;
export const REGION = /^[a-z]{2}$/;

export interface EntireOptions extends ToolOptions {
  limitMs?: number;
  signal?: AbortSignal;
}

export type Why = 'missing' | 'signed-out' | 'slow' | 'refused' | 'unknown';
export interface Failed {
  ok: false;
  why: Why;
  text: string;
  status?: number;
  code?: string;
  // Entire itself did not say no: what was asked for may have been done.
  unsure?: true;
}
export type Answer<T> = { ok: true; value: T } | Failed;

export type Fields = Record<string, unknown>;
export const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
export const listOf = (v: unknown): Fields[] => (Array.isArray(v) ? v.map(fieldsOf) : []);
// Text of others: nothing in it can turn the reading direction, and nothing looks like a key.
export const said = (v: unknown, max = SAID_MAX): string => (typeof v === 'string' ? clean(v).slice(0, max) : '');
export const numberOf = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : null);
export const timeOf = (v: unknown): number | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);

export const failed = (why: Why, text: string, more: Pick<Failed, 'status' | 'code' | 'unsure'> = {}): Failed => ({ ok: false, why, text: oneLine(text), ...more });

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

// Any command of Entire that answers in JSON.
export async function tell(args: string[], set: EntireOptions & { cwd?: string; input?: string; blankDone?: boolean; maxBytes?: number } = {}): Promise<Answer<unknown>> {
  const tool = findTool('entire', set);
  if (tool === null) return failed('missing', 'entire was not found on this computer');
  const run = (argv: string[], input?: string): Promise<Run> => runTool(tool.file, argv, {
    cwd: set.cwd ?? homedir(), env: { ...tool.env, ENTIRE_NO_AUTO_UPDATE: '1' }, limitMs: set.limitMs ?? LIMIT_MS, maxBytes: set.maxBytes ?? ANSWER_BYTES,
    ...(input === undefined ? {} : { input }), ...(set.signal === undefined ? {} : { signal: set.signal }),
  });
  let got: Run;
  try {
    got = await run(args, set.input);
  } catch (error) {
    const why = (error as Error).message;
    return failed(why.startsWith('did not answer') ? 'slow' : 'unknown', 'Entire ' + why, { unsure: true });
  }
  const value = parse(got.out);
  // The command ends with an error for every status but 2xx, so a DELETE answered without a body is done.
  if (got.code === 0 && set.blankDone === true && got.out.trim() === '') return { ok: true, value: undefined };
  if (got.code === 0) return value === undefined ? failed('unknown', 'the answer is not JSON', { unsure: true }) : { ok: true, value };
  // Brain on this computer says no on stderr, as JSON over several lines.
  const { status, code, detail, error, message } = fieldsOf(value ?? parse(got.err));
  const words = [detail, error, message].find((v): v is string => typeof v === 'string' && v !== '');
  // It needs no login, and what ends with an error there did nothing.
  const local = args[0] === 'brain';
  // Without a login the command ends before it asks anything, so there is no 401 then.
  if (!local && (status === 401 || words === undefined)) {
    const login = await run(['auth', 'status', '--json']).then((r) => fieldsOf(parse(r.out)), () => ({} as Fields));
    if (login.logged_in === false) return failed('signed-out', 'nobody is signed in to Entire on this computer');
  }
  return failed('refused', words ?? (got.err.trim().split('\n')[0] || 'ended with code ' + String(got.code)), {
    ...(typeof status === 'number' ? { status } : {}), ...(typeof code === 'string' ? { code: said(code) } : {}),
    ...(!local && (words === undefined || (typeof status === 'number' && status >= 500)) ? { unsure: true as const } : {}),
  });
}

// One question to Entire's service. Without a region it goes to the one the owner's account lives in.
export function ask(path: string, opts: { region?: string; method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: object } = {}, set: EntireOptions = {}): Promise<Answer<unknown>> {
  const { region, method = 'GET', body } = opts;
  // The body goes in on stdin: a field on the command line would be converted, or read as a file's name.
  return tell(['api', ...(region !== undefined && REGION.test(region) ? ['--jurisdiction', region] : ['--to', 'cell']), ...(method === 'GET' ? [] : ['-X', method]),
    ...(body === undefined ? [] : ['--input', '-']), path], { ...set, blankDone: method === 'DELETE', ...(body === undefined ? {} : { input: JSON.stringify(body) }) });
}
