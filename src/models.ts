// Asks the model the owner picked, through a tool that is logged in already or a server on their network.

import { spawn } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { validServer } from './ntfy.js';
import { KEYS } from './secrets.js';

export type Provider = 'claude' | 'codex' | 'hummin' | 'local';
export const PROVIDERS: readonly Provider[] = ['claude', 'codex', 'hummin', 'local'];
// What Hummin calls a server of the owner's own: engine, host, port. The host may hold spaces.
const OWN_SERVER = /^(?:colibri|llamacpp)-.+-\d+$/;
// Whether a model costs no tokens at a provider.
export const isLocal = (provider: string, model: string): boolean =>
  provider === 'local' || (provider === 'hummin' && OWN_SERVER.test(model.split('/')[0]!));

export interface Question {
  rules: string;
  // The JSON schema of the answer.
  schema: Record<string, unknown>;
  body: string;
}

export interface Answer {
  // As the model gave it: whoever asked checks it.
  answer: unknown;
  tokens: number;
  ms: number;
}

const ERROR_MAX = 300;
const CALL_MS = 90_000;
const ANSWER_MAX = 1024 * 1024;
// Any other long run of letters and digits, hidden in an error or a note.
const LONG = /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g;
const SECRETS = [...KEYS, LONG];

const flat = (text: string): string => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\s\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();

// One line without control characters. It keeps ids and long names, which the next function would hide.
export const plainLine = (text: string, max: number): string => flat(text).slice(0, max);

const mask = (secrets: RegExp[], text: string): string => secrets.reduce((out, secret) => out.replace(secret, (_all, lead: unknown) => (typeof lead === 'string' ? lead : '') + '[hidden]'), text);
const hidden = (secrets: RegExp[], text: string): string => mask(secrets, flat(text));

// For a title: hashes and long names stay.
export const hideKeys = (text: string): string => hidden(KEYS, text);

// One line of another's text: no invisible or direction-changing character (one must not split a key from its pattern), and nothing that looks like a key.
export const clean = (text: string): string => hideKeys(text.replace(/\p{Cf}/gu, ''));

// As clean, but the line breaks stay. Over the whole text, so that a key of several lines goes too.
export const cleanLines = (text: string): string => mask(KEYS, text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\p{Cf}/gu, '')
  .replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/(?:(?!\n)[\s\x00-\x1f\x7f-\x9f])+/g, ' ').trim());

// The same for an error or a note, where any long run is hidden too.
export const oneLine = (text: string, max = ERROR_MAX): string => hidden(SECRETS, text).slice(0, max);

// The provider's own words, one line of at most 300 characters without anything that looks like a key.
export class ModelError extends Error {
  // What the failed call cost, as far as the provider said.
  constructor(message: string, readonly tokens: number) {
    super(oneLine(message));
  }
}

export interface Models {
  // address and key: only for local, and there the address is never null.
  list(provider: Provider, address: string | null, key?: string | null): Promise<{ models: string[] } | { reason: string }>;
  // Throws a ModelError.
  ask(provider: Provider, model: string, question: Question, address: string | null, key?: string | null): Promise<Answer>;
  // Ends what runs. Nothing starts after it.
  stop(): Promise<void>;
}

export interface Run {
  code: number | null;
  out: string;
  err: string;
}

// A tool in its own process group, never through a shell: at the limit the whole group is ended.
export function runTool(
  file: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; limitMs: number; input?: string; signal?: AbortSignal; maxBytes?: number },
): Promise<Run> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new Error('stopped'));
      return;
    }
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: 'pipe' });
    // With too many files open there are no streams either.
    if (child.pid === undefined) {
      child.on('error', reject);
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const max = opts.maxBytes ?? ANSWER_MAX;
    let size = 0;
    let done = false;
    const settle = (finish: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stopped);
      finish();
    };
    const end = (why: string): void => settle(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // The group is gone already.
      }
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      reject(new Error(why));
    });
    const stopped = (): void => end('stopped');
    const timer = setTimeout(() => end('did not answer in ' + String(opts.limitMs / 1000) + ' s'), opts.limitMs);
    opts.signal?.addEventListener('abort', stopped);
    const take = (into: Buffer[]) => (chunk: Buffer): void => {
      size += chunk.length;
      if (size > max) end('answered more than ' + String(max / ANSWER_MAX) + ' MB');
      else into.push(chunk);
    };
    child.stdout.on('data', take(out));
    child.stderr.on('data', take(err));
    // A tool may end before it has read its input. No stream may end the process: close says how it went.
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on('error', () => {});
    child.on('close', (code) => settle(() => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() })));
    child.stdin.end(opts.input ?? '');
  });
}

export interface ToolOptions {
  env?: NodeJS.ProcessEnv;
  // Looked in after PATH.
  dirs?: string[];
}

// What says that Claude runs inside another session. The other CLAUDE_CODE_ names hold the login and the choice of provider.
const SURROUNDING = /^CLAUDECODE$|^CLAUDE_CODE_(MESSAGING|SESSION|ENTRYPOINT|SSE)/;

// The tool's file and the environment to run it in, or null. A broker or an MCP server may have a short PATH.
export function findTool(name: string, opts: ToolOptions = {}): { file: string; env: NodeJS.ProcessEnv } | null {
  const env = opts.env ?? process.env;
  const node = dirname(process.execPath);
  const dirs = opts.dirs ?? [join(env.HOME ?? homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', node];
  for (const dir of [...(env.PATH ?? '').split(delimiter).filter(Boolean), ...dirs]) {
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (!statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('MURMUR_') && !(name === 'claude' && SURROUNDING.test(key))));
    // hummin is a script that needs node.
    return { file, env: { ...clean, PATH: [dir, node, env.PATH].filter(Boolean).join(delimiter) } };
  }
  return null;
}

// No project instructions can be read from a folder with nothing in it.
function emptyFolder(home: string): string {
  const dir = join(home, 'assistant-empty');
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === false) rmSync(dir);
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
  return dir;
}

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

const events = (out: string): Fields[] => out.split('\n').map((line) => fields(parse(line)));

// A server may say the key back, also inside JSON. Taken out before a line is cut, so no half of it stays.
const without = (key: string | null, said: string): string =>
  (key === null ? said : said.replaceAll(JSON.stringify(key).slice(1, -1), '[hidden]').replaceAll(key, '[hidden]'));

// The JSON object in a text, which may stand in a fenced block.
function answerIn(said: string, tokens: number, key: string | null = null): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/.exec(said)?.[1];
  const found = parse(fenced ?? said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1));
  if (found === undefined) throw new ModelError('the answer is not JSON: ' + without(key, said), tokens);
  return found;
}

// Hummin warns about each old pattern in its settings before it says what went wrong.
const WARNING = /^(?:\x1b\[[0-9;]*m)*Warning:/;
const failed = (run: Run): string => {
  const told = [run.err, run.out].map((said) => said.split('\n').filter((line) => !WARNING.test(line)).join('\n').trim());
  return told.find(Boolean) ?? (run.err.trim() || run.out.trim() || 'ended with code ' + String(run.code));
};

const CLAUDE_MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const CODEX_TOOLS = /shell|exec|tool|browser|computer|apps|in_app|plugin|hook|mcp|skill|agent|image|goal|memory|memories|code_mode|workspace|search|artifact|repl/;

type Asked = { answer: unknown; tokens: number };
type Exec = (args: string[], input?: string) => Promise<Run>;

function claudeAnswer(run: Run): Asked {
  const parsed = parse(run.out);
  const result = fields(Array.isArray(parsed) ? parsed.at(-1) : parsed);
  const usage = fields(result.usage);
  const tokens = num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens) + num(usage.output_tokens);
  if (result.is_error === true || result.structured_output === undefined) {
    throw new ModelError(text(result.result) || failed(run), tokens);
  }
  return { answer: result.structured_output, tokens };
}

async function codexFlags(exec: Exec): Promise<string[]> {
  const run = await exec(['features', 'list']);
  const features = run.out.split('\n').flatMap((line) => {
    const [, name, stage, on] = /^(\S+)\s+(.*?)\s+(true|false)\s*$/.exec(line) ?? [];
    return name === undefined ? [] : [{ name, stage, on: on === 'true' }];
  });
  if (!['shell_tool', 'unified_exec'].every((needed) => features.some((f) => f.name === needed))) {
    throw new ModelError('codex does not list its shell features, so it cannot be run without tools: ' + failed(run), 0);
  }
  return features.filter((f) => f.on && f.stage !== 'removed' && CODEX_TOOLS.test(f.name)).flatMap((f) => ['--disable', f.name]);
}

function codexAnswer(run: Run): Asked {
  const all = events(run.out);
  const turn = all.find((e) => e.type === 'turn.completed');
  const usage = fields(turn?.usage);
  const tokens = num(usage.input_tokens) + num(usage.output_tokens);
  const items = all.filter((e) => e.item !== undefined).map((e) => fields(e.item));
  // A tool under a name the list above does not know yet must not go unnoticed.
  const other = items.find((item) => !['agent_message', 'reasoning', 'error'].includes(text(item.type)));
  if (other !== undefined) throw new ModelError('codex used a tool (' + text(other.type) + '), so its answer was thrown away', tokens);
  if (turn === undefined) {
    const said = all.map((e) => text(fields(e.error).message) || (e.type === 'error' ? text(e.message) : '') || text(fields(e.item).message)).filter(Boolean);
    throw new ModelError(said.at(-1) ?? failed(run), tokens);
  }
  const message = items.filter((item) => item.type === 'agent_message').at(-1);
  return { answer: answerIn(text(message?.text), tokens), tokens };
}

function humminAnswer(run: Run): Asked {
  const message = fields(events(run.out).filter((e) => e.type === 'message_end' && fields(e.message).role === 'assistant').at(-1)?.message);
  const usage = fields(message.usage);
  const tokens = num(usage.totalTokens) || num(usage.input) + num(usage.output) + num(usage.cacheRead) + num(usage.cacheWrite);
  if (message.stopReason !== 'stop') {
    throw new ModelError(text(message.errorMessage) || (text(message.stopReason) && 'hummin stopped: ' + text(message.stopReason)) || failed(run), tokens);
  }
  return { answer: answerIn(list(message.content).map((part) => (fields(part).type === 'text' ? text(fields(part).text) : '')).join(''), tokens), tokens };
}

async function capped(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > ANSWER_MAX) throw new Error('answered more than 1 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

export function openModels(home: string, opts: ToolOptions & { limitMs?: number } = {}): Models {
  const stopper = new AbortController();
  const running = new Set<Promise<unknown>>();
  const limitMs = opts.limitMs ?? CALL_MS;

  const tool = (name: string): Exec => {
    const found = findTool(name, opts);
    if (found === null) throw new ModelError(name + ' was not found on this computer', 0);
    return (args, input) => runTool(found.file, args, { cwd: emptyFolder(home), env: found.env, limitMs, signal: stopper.signal, ...(input === undefined ? {} : { input }) });
  };

  async function server(address: string | null, key: string | null, path: string, body?: unknown): Promise<{ status: number; body: string }> {
    const origin = validServer(address);
    if (origin === null) throw new ModelError('the address must be http or https with a host and port only', 0);
    const signal = AbortSignal.any([stopper.signal, AbortSignal.timeout(limitMs)]);
    try {
      const res = await fetch(origin + path, {
        // The key must not follow a redirect.
        redirect: 'manual',
        signal,
        headers: { ...(key === null ? {} : { authorization: 'Bearer ' + key }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      });
      const got = await capped(res);
      if (res.status >= 300 && res.status < 400) throw new ModelError('the server redirected (' + String(res.status) + ')', 0);
      return { status: res.status, body: got };
    } catch (error) {
      if (stopper.signal.aborted) throw new ModelError('stopped', 0);
      if (signal.aborted) throw new ModelError('the server did not answer in ' + String(limitMs / 1000) + ' s', 0);
      // fetch's own TypeError may name the address.
      if (error instanceof TypeError) throw new ModelError('could not reach the server', 0);
      throw error;
    }
  }

  const refused = (res: { status: number; body: string }, key: string | null): ModelError => new ModelError(
    ![401, 403].includes(res.status) ? 'the server answered ' + String(res.status) + ': ' + without(key, res.body)
      : key === null ? 'the server asks for a key' : 'the server refused the key', 0);

  async function models(provider: Provider, address: string | null, key: string | null): Promise<string[]> {
    if (provider === 'local') {
      const res = await server(address, key, '/v1/models');
      if (res.status !== 200) throw refused(res, key);
      const data = fields(parse(res.body)).data;
      if (!Array.isArray(data)) throw new ModelError('the server gave no list of models', 0);
      return data.map((m) => text(fields(m).id)).filter(Boolean);
    }
    const exec = tool(provider);
    if (provider === 'claude') return CLAUDE_MODELS;
    const run = await exec(provider === 'codex' ? ['debug', 'models'] : ['--list-models']);
    if (provider === 'codex') {
      const found = fields(parse(run.out)).models;
      if (!Array.isArray(found)) throw new ModelError(failed(run), 0);
      return found.map(fields).filter((m) => m.visibility === 'list').map((m) => text(m.slug)).filter(Boolean);
    }
    const lines = run.out.split('\n');
    const header = lines.findIndex((line) => /^provider\s+model\b/.test(line));
    if (header < 0) throw new ModelError(failed(run), 0);
    return lines.slice(header + 1).flatMap((line) => {
      // A provider's name may hold a space: the columns stand at least two apart.
      const [from, model] = line.trim().split(/\s{2,}/);
      return model === undefined ? [] : [from + '/' + model];
    });
  }

  async function local(model: string, question: Question, address: string | null, key: string | null): Promise<Asked> {
    const body = {
      model,
      temperature: 0,
      messages: [{ role: 'system', content: question.rules }, { role: 'user', content: question.body }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: question.schema } },
    };
    let res = await server(address, key, '/v1/chat/completions', { ...body, chat_template_kwargs: { enable_thinking: false } });
    if (res.status === 400 || res.status === 422) res = await server(address, key, '/v1/chat/completions', body);
    if (res.status !== 200) throw refused(res, key);
    const reply = fields(parse(res.body));
    const usage = fields(reply.usage);
    const tokens = num(usage.total_tokens) || num(usage.prompt_tokens) + num(usage.completion_tokens);
    return { answer: answerIn(text(fields(fields(list(reply.choices)[0]).message).content), tokens, key), tokens };
  }

  async function call(provider: Provider, model: string, question: Question, address: string | null, key: string | null): Promise<Asked> {
    if (provider === 'local') return local(model, question, address, key);
    const exec = tool(provider);
    const schema = JSON.stringify(question.schema);
    if (provider === 'claude') {
      return claudeAnswer(await exec(['-p', '--safe-mode', '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--model', model,
        '--max-budget-usd', '0.20', '--system-prompt', question.rules, '--json-schema', schema, '--output-format', 'json'], question.body));
    }
    if (provider === 'hummin') {
      const rules = question.rules + '\n\nAnswer with one JSON object and nothing else. It follows this JSON schema:\n' + schema;
      // Hummin knows the servers of the owner's own only through this extension of its own.
      const servers = isLocal(provider, model) ? ['--extension', join(opts.env?.HOME ?? homedir(), '.hummin', 'agent', 'extensions', 'hummin-local.ts')] : [];
      return humminAnswer(await exec(['-p', '--model', model, '--thinking', 'off', '--no-tools', '--no-session', '--no-extensions', ...servers, '--no-skills',
        '--no-context-files', '--system-prompt', rules, '--mode', 'json'], question.body));
    }
    const disable = await codexFlags(exec);
    const files = mkdtempSync(join(home, 'assistant-codex-'));
    try {
      writeFileSync(join(files, 'rules.txt'), question.rules);
      writeFileSync(join(files, 'schema.json'), schema);
      return codexAnswer(await exec(['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '-s', 'read-only', ...disable,
        '-c', 'model_instructions_file=' + JSON.stringify(join(files, 'rules.txt')), '-c', 'project_doc_max_bytes=0', '-c', 'model_reasoning_effort="low"',
        '-m', model, '-C', emptyFolder(home), '--output-schema', join(files, 'schema.json'), '--json', '-'], question.body));
    } finally {
      rmSync(files, { recursive: true, force: true });
    }
  }

  // stop() waits for these, so nothing of a call is left behind.
  function tracked<T>(work: () => Promise<T>): Promise<T> {
    const made = stopper.signal.aborted ? Promise.reject(new ModelError('stopped', 0)) : work();
    const settled = made.catch(() => {}).finally(() => running.delete(settled));
    running.add(settled);
    return made;
  }

  const words = (error: unknown): string => (error as Error).message;

  return {
    list: (provider, address, key = null) => tracked(async () => ({ models: await models(provider, address, key) })).catch((error: unknown) => ({ reason: oneLine(words(error)) })),
    ask: (provider, model, question, address, key = null) => tracked(async () => {
      const from = Date.now();
      const got = await call(provider, model, question, address, key);
      return { ...got, ms: Date.now() - from };
    }).catch((error: unknown) => {
      throw error instanceof ModelError ? error : new ModelError(words(error), 0);
    }),
    stop: async () => {
      stopper.abort();
      await Promise.all(running);
    },
  };
}
