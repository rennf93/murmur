import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ModelError, findTool, isLocal, oneLine, openModels, runTool } from '../src/models.js';
import type { Models, Provider, Question } from '../src/models.js';
import { fakeTool, fromChild, runOut, textOf } from './fixtures/tools.js';

const root = mkdtempSync(join(tmpdir(), 'murmur-models-'));
const question: Question = { rules: 'Give a title.', schema: { type: 'object' }, body: 'the thread' };
const open: Models[] = [];
let count = 0;

function folder(): string {
  const dir = join(root, String((count += 1)));
  mkdirSync(dir);
  return dir;
}

// A home and a folder of fake tools of its own; nothing else is on the PATH.
function setup(tools: Record<string, string> = {}, limitMs?: number, env: NodeJS.ProcessEnv = {}) {
  const bin = folder();
  const home = folder();
  const fakes = Object.fromEntries(Object.entries(tools).map(([name, body]) => [name, fakeTool(bin, name, body)]));
  const models = openModels(home, { env: { PATH: bin, ...env }, dirs: [], ...(limitMs === undefined ? {} : { limitMs }) });
  open.push(models);
  return { bin, home, fakes, models };
}

const usage = { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 };
const claude = (result: unknown) => `say(${JSON.stringify(result)})`;
const goodClaude = claude({ structured_output: { threads: [] }, usage });

const features = ['shell_tool        stable             true', 'unified_exec      stable             true', 'apps              stable             true',
  'guardian_approval stable             true', 'browser_use       under development  false', 'code_mode_host    removed            true', 'in_app_browser    stable             true'];
const codex = (events: unknown[], list = features) => `
if (args[0] === 'features') say(...${JSON.stringify(list)});
else if (args[0] === 'debug') say({ models: [{ slug: 'm-one', visibility: 'list' }, { slug: 'm-hid', visibility: 'hide' }] });
else {
  const at = args.find((a) => a.startsWith('model_instructions_file=')).split('=').slice(1).join('=');
  fs.writeFileSync(__dirname + '/rules.seen', fs.readFileSync(JSON.parse(at), 'utf8') + '|' + fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
  say(...${JSON.stringify(events)});
}`;
const said = { type: 'item.completed', item: { type: 'agent_message', text: '{"a":1}' } };
const turn = { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 8, output_tokens: 5 } };
const note = { type: 'item.completed', item: { type: 'error', message: 'code mode is off' } };

const humminEnd = (message: object) => ({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', ...message } });
const hummin = (...events: unknown[]) => `say(...${JSON.stringify(events)})`;

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(open.splice(0).map((m) => m.stop()));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the one line of an error', () => {
  it.each([
    'bad key sk-ant-REDACTED',
    'token ghp_abcdefghij0123456789',
    'eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl here',
    'Authorization: Bearer abc.def.ghi',
    'api_key="hunter2hunter2"',
    'id 0123456789abcdef0123456789abcdef01',
    'connect postgres://app:Zebra!9quartz@db.example/prod failed',
  ])('hides what looks like a key in %s', (text) => {
    expect(oneLine(text)).toContain('[hidden]');
  });

  it.each([
    ['postgres://app:Zebra!9@quartz@db.example/prod', 'postgres://app:[hidden]@db.example/prod'],
    ['redis://:Zebra!9quartz@cache.example', 'redis://:[hidden]@cache.example'],
    ['http://host.example:8080/a@b', 'http://host.example:8080/a@b'],
  ])('hides only the password of %s', (text, shown) => {
    expect(oneLine(text)).toBe(shown);
  });

  it('is one short line without control characters', () => {
    expect(oneLine('\x1b[31mred\x1b[0m\r\nnext\x07 line')).toBe('red next line');
    expect(oneLine('x '.repeat(400))).toHaveLength(300);
  });
});

describe('a tool', () => {
  it('is found in the folders after PATH, with its folder and that of node in front', () => {
    const bin = folder();
    fakeTool(bin, 'hummin', '');
    mkdirSync(join(bin, 'codex'));
    const found = findTool('hummin', { env: { MURMUR_HOME: 'x', KEEP: '1' }, dirs: [bin] });
    expect(found).toEqual({ file: join(bin, 'hummin'), env: { KEEP: '1', PATH: bin + ':' + dirname(process.execPath) } });
    expect(findTool('codex', { env: {}, dirs: [bin] })).toBeNull();
    expect(findTool('no-such-tool-here')).toBeNull();
    expect(findTool('no-such-tool-here', { env: {} })).toBeNull();
    expect(findTool('node', { env: { HOME: bin } })).not.toBeNull();
  });

  it('that is missing is listed and asked with a reason that names it', async () => {
    const { models } = setup();
    for (const provider of ['claude', 'codex', 'hummin'] as const) {
      expect(await models.list(provider, null)).toEqual({ reason: provider + ' was not found on this computer' });
    }
    await expect(models.ask('claude', 'haiku', question, null)).rejects.toThrow('claude was not found');
  });

  it('that cannot start gives its error', async () => {
    await expect(runTool(join(root, 'nothing'), [], { cwd: root, env: {}, limitMs: 500 })).rejects.toThrow('ENOENT');
  });

  it('may end before it has read its input', async () => {
    const run = await runTool('/bin/sh', ['-c', 'exit 0'], { cwd: root, env: {}, limitMs: 20_000, input: 'x'.repeat(4 * 1024 * 1024) });
    expect(run.code).toBe(0);
  });

  it('that hangs is ended with its children', async () => {
    const { bin, models } = setup({ claude: `const c = require('child_process').spawn('/bin/sleep', ['30'], { stdio: 'inherit' }); fs.writeFileSync(__dirname + '/pid', String(c.pid)); setInterval(() => {}, 1000);` }, 300);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = expect(models.ask('claude', 'haiku', question, null)).rejects.toThrow('did not answer in 0.3 s');
    await runOut(() => textOf(join(bin, 'pid')) !== '', 300);
    await asked;
    const pid = Number(textOf(join(bin, 'pid')));
    await fromChild(() => expect(() => process.kill(pid, 0)).toThrow());
  });

  it('whose group is gone while something still holds its pipe is given up on', async () => {
    const { bin, models } = setup({ claude: `const c = require('child_process').spawn('/bin/sleep', ['30'], { stdio: 'inherit', detached: true }); c.unref(); fs.writeFileSync(__dirname + '/pid', process.pid + ' ' + c.pid);` }, 300);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = expect(models.ask('claude', 'haiku', question, null)).rejects.toThrow('did not answer');
    const pids = (): number[] => textOf(join(bin, 'pid')).split(' ').map(Number);
    const over = (pid: number): boolean => {
      try {
        return !process.kill(pid, 0);
      } catch {
        return true;
      }
    };
    await runOut(() => pids().length === 2 && over(pids()[0]!), 300);
    await asked;
    process.kill(pids()[1]!);
  });

  it('that answers more than 1 MB is cut off', async () => {
    const { models } = setup({ claude: `process.stdout.write('x'.repeat(2 * 1024 * 1024)); setInterval(() => {}, 1000);` });
    await expect(models.ask('claude', 'haiku', question, null)).rejects.toThrow('answered more than 1 MB');
  });

  it('is ended by stop, and nothing starts after it', async () => {
    const { bin, models, fakes } = setup({ claude: `fs.writeFileSync(__dirname + '/up', ''); setInterval(() => {}, 1000);` });
    const asked = expect(models.ask('claude', 'haiku', question, null)).rejects.toThrow('stopped');
    await fromChild(() => expect(existsSync(join(bin, 'up'))).toBe(true));
    await models.stop();
    await asked;
    await expect(models.ask('claude', 'haiku', question, null)).rejects.toThrow('stopped');
    expect(await models.list('claude', null)).toEqual({ reason: 'stopped' });
    expect(fakes.claude!.calls()).toHaveLength(1);
    await expect(runTool('/bin/sleep', ['1'], { cwd: root, env: {}, limitMs: 500, signal: AbortSignal.abort() })).rejects.toThrow('stopped');
  });
});

describe('claude', () => {
  it('gets the body on stdin, in an empty folder, without the variables of murmur or a session', async () => {
    const env = { MURMUR_HOME: 'x', CLAUDECODE: '1', KEEP: '1' };
    const { home, fakes, models } = setup({ claude: goodClaude }, undefined, env);
    mkdirSync(join(home, 'assistant-empty', 'sub'), { recursive: true });
    writeFileSync(join(home, 'assistant-empty', 'CLAUDE.md'), 'no');
    expect(await models.ask('claude', 'haiku', question, null)).toMatchObject({ answer: { threads: [] }, tokens: 10 });
    const [call] = fakes.claude!.calls();
    expect(call!.input).toBe('the thread');
    expect(call!.args).toEqual(['-p', '--safe-mode', '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--model', 'haiku', '--max-budget-usd', '0.20',
      '--system-prompt', 'Give a title.', '--json-schema', '{"type":"object"}', '--output-format', 'json']);
    expect(call!.cwd.endsWith('assistant-empty')).toBe(true);
    expect(readdirSync(call!.cwd)).toEqual([]);
    expect(Object.keys(call!.env).filter((k) => /MURMUR|CLAUDE/.test(k))).toEqual([]);
    expect(call!.env.KEEP).toBe('1');
  });

  it.each([
    ['CLAUDECODE', false],
    ['CLAUDE_CODE_MESSAGING_SOCKET', false],
    ['CLAUDE_CODE_SESSION_ID', false],
    ['CLAUDE_CODE_ENTRYPOINT', false],
    ['CLAUDE_CODE_SSE_PORT', false],
    ['CLAUDE_CODE_OAUTH_TOKEN', true],
    ['CLAUDE_CODE_USE_BEDROCK', true],
    ['CLAUDE_CODE_USE_VERTEX', true],
  ])('leaves %s in its environment: %s', (name, kept) => {
    const bin = folder();
    fakeTool(bin, 'claude', '');
    expect(name in findTool('claude', { env: { [name]: '1' }, dirs: [bin] })!.env).toBe(kept);
  });

  it('does not follow a link put where the empty folder stands', async () => {
    const { home, models } = setup({ claude: goodClaude });
    const other = folder();
    writeFileSync(join(other, 'kept'), '');
    symlinkSync(other, join(home, 'assistant-empty'));
    await models.ask('claude', 'haiku', question, null);
    expect(readdirSync(other)).toEqual(['kept']);
  });

  it('reads the older answer that is a list', async () => {
    const { models } = setup({ claude: claude([{ type: 'system' }, { structured_output: 1, usage }]) });
    expect((await models.ask('claude', 'haiku', question, null)).answer).toBe(1);
  });

  it.each([
    ['its own words', claude({ is_error: true, result: 'Credit is too low', usage }), 'Credit is too low', 10],
    ['no answer', claude({ usage }), '"usage"', 10],
    ['what stderr says', `process.stderr.write('boom'); process.exit(1)`, 'boom', 0],
    ['nothing at all', `process.exit(3)`, 'ended with code 3', 0],
  ])('fails with %s', async (_, body, message, tokens) => {
    const { models } = setup({ claude: body });
    const error = await models.ask('claude', 'haiku', question, null).catch((e: unknown) => e as ModelError);
    expect(error).toBeInstanceOf(ModelError);
    expect((error as ModelError).message).toContain(message);
    expect((error as ModelError).tokens).toBe(tokens);
  });

  it('shows no key from an error', async () => {
    const { models } = setup({ claude: claude({ is_error: true, result: 'bad key sk-ant-REDACTED' }) });
    await expect(models.ask('claude', 'haiku', question, null)).rejects.toThrow('bad key [hidden]');
  });

  it('has a fixed list', async () => {
    expect(await setup({ claude: '' }).models.list('claude', null)).toEqual({ models: ['haiku', 'sonnet', 'opus', 'fable'] });
  });
});

describe('codex', () => {
  it('runs without the features that give it tools, and leaves no file behind', async () => {
    const { bin, home, fakes, models } = setup({ codex: codex([{ type: 'item.completed', item: { type: 'reasoning' } }, note, said, turn]) });
    expect(await models.ask('codex', 'm-one', question, null)).toMatchObject({ answer: { a: 1 }, tokens: 15 });
    const { args, input } = fakes.codex!.calls()[1]!;
    expect(args.filter((_, i) => args[i - 1] === '--disable')).toEqual(['shell_tool', 'unified_exec', 'apps', 'in_app_browser']);
    expect(args).toContain('model_reasoning_effort="low"');
    expect(args.at(-1)).toBe('-');
    expect(input).toBe('the thread');
    expect(readFileSync(join(bin, 'rules.seen'), 'utf8')).toBe('Give a title.|{"type":"object"}');
    expect(readdirSync(home)).toEqual(['assistant-empty']);
  });

  it.each([
    ['a tool it ran', [{ type: 'item.started', item: { type: 'command_execution' } }, said, turn], 'used a tool (command_execution)', 15],
    ['a failed turn', [note, { type: 'turn.failed', error: { message: 'out of quota' } }], 'out of quota', 0],
    ['an error event', [{ type: 'error', message: 'no login' }], 'no login', 0],
    ['an error item', [note], 'code mode is off', 0],
    ['nothing', ['garbage'], 'garbage', 0],
    ['no message', [turn], 'not JSON', 15],
  ])('fails on %s', async (_, events, message, tokens) => {
    const { models } = setup({ codex: codex(events) });
    await expect(models.ask('codex', 'm-one', question, null)).rejects.toMatchObject({ message: expect.stringContaining(message), tokens });
  });

  it('is refused when its shell features are not listed', async () => {
    const { fakes, models } = setup({ codex: codex([], ['apps  stable  true']) });
    await expect(models.ask('codex', 'm-one', question, null)).rejects.toThrow('cannot be run without tools');
    expect(fakes.codex!.calls()).toHaveLength(1);
  });

  it.each([
    ['the listed models', codex([]), { models: ['m-one'] }],
    ['a reason', `process.stderr.write('not logged in')`, { reason: 'not logged in' }],
  ])('lists %s', async (_, body, expected) => {
    expect(await setup({ codex: body }).models.list('codex', null)).toEqual(expected);
  });
});

describe('hummin', () => {
  const text = (value: string) => [{ type: 'thinking' }, { type: 'text', text: value }];

  it('is told the schema in its rules and its last answer is read', async () => {
    const { fakes, models } = setup({ hummin: hummin(
      { type: 'message_end', message: { role: 'user' } },
      humminEnd({ content: text('```json\n{"a":2}\n```'), usage: { totalTokens: 7 } }),
      { type: 'message_end', message: { role: 'toolResult' } },
    ) });
    expect(await models.ask('hummin', 'p/m', question, null)).toMatchObject({ answer: { a: 2 }, tokens: 7 });
    const { args } = fakes.hummin!.calls()[0]!;
    expect(args[args.indexOf('--system-prompt') + 1]).toContain('{"type":"object"}');
    expect(args).toContain('--no-tools');
  });

  it.each<[string, NodeJS.ProcessEnv, string | null]>([
    ['llamacpp-studio 1-9980/qwen3-30b', { HOME: '/home/ada' }, '/home/ada'],
    ['colibri-studio-8080/qwen3-30b', {}, homedir()],
    ['openrouter/llamacpp-studio-9980', { HOME: '/home/ada' }, null],
  ])('loads no extension but the one that knows your own servers, and only for them: %s', async (model, env, home) => {
    const { fakes, models } = setup({ hummin: hummin(humminEnd({ content: text('{"a":1}') })) }, undefined, env);
    await models.ask('hummin', model, question, null);
    const { args } = fakes.hummin!.calls()[0]!;
    expect(args[args.indexOf('--model') + 1]).toBe(model);
    expect(args.slice(args.indexOf('--no-extensions'), args.indexOf('--no-skills'))).toEqual(
      ['--no-extensions', ...(home === null ? [] : ['--extension', join(home, '.hummin', 'agent', 'extensions', 'hummin-local.ts')])]);
  });

  const warnings = Array.from({ length: 11 }, (_, i) => 'Warning: No models match pattern "old-' + String(i) + '/*"');
  it.each<[string, string[], string[], string]>([
    ['the error behind its warnings', [...warnings, 'Error: Model "x" not found'], [], 'Error: Model "x" not found'],
    ['the error between colored ones', ['\x1b[33m' + warnings[0]! + '\x1b[39m', 'Error: no', warnings[1]!], [], 'Error: no'],
    ['what it printed, not the warnings', warnings, ['No models available.'], 'No models available.'],
    ['the warnings when there is nothing else', [warnings[0]!], [], warnings[0]!],
  ])('gives as its reason %s', async (_, err, out, reason) => {
    const body = `process.stderr.write(${JSON.stringify(err.join('\n'))}); say(...${JSON.stringify(out)}); process.exitCode = 1;`;
    expect(await setup({ hummin: body }).models.list('hummin', null)).toEqual({ reason });
  });

  it('adds the four counts when there is no total', async () => {
    const { models } = setup({ hummin: hummin(humminEnd({ content: text('so: {"a":3}.'), usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } })) });
    expect(await models.ask('hummin', 'p/m', question, null)).toMatchObject({ answer: { a: 3 }, tokens: 10 });
  });

  it.each([
    ['a refusal with exit 0', humminEnd({ stopReason: 'error', errorMessage: 'no balance' }), 'no balance'],
    ['a cut answer', humminEnd({ stopReason: 'length' }), 'hummin stopped: length'],
    ['no message', { type: 'other' }, '"other"'],
  ])('fails on %s', async (_, event, message) => {
    await expect(setup({ hummin: hummin(event) }).models.ask('hummin', 'p/m', question, null)).rejects.toThrow(message);
  });

  it.each([
    ['provider/model', `say('provider  model      context', 'acme      big-one    200K', '')`, { models: ['acme/big-one'] }],
    ['a provider with a space in its name', `say('provider  model  context', 'llamacpp-studio 1-9980  qwen3-30b  32K')`, { models: ['llamacpp-studio 1-9980/qwen3-30b'] }],
    ['a reason', `say('No models available.')`, { reason: 'No models available.' }],
  ])('lists %s', async (_, body, expected) => {
    expect(await setup({ hummin: body }).models.list('hummin', null)).toEqual(expected);
  });
});

describe('a local model', () => {
  it.each<[Provider, string, boolean]>([
    ['local', 'qwen3-30b', true],
    ['hummin', 'llamacpp-studio-9980/qwen3-30b', true],
    ['hummin', 'colibri-studio-8080/qwen/qwen3-30b', true],
    ['hummin', 'llamacpp-studio 1-9980/qwen3-30b', true],
    ['hummin', 'openrouter/llamacpp-studio-9980', false],
    ['hummin', 'local-cloud-1/qwen3-30b', false],
    ['hummin', 'llamacpp/qwen3-30b', false],
    ['claude', 'llamacpp-studio-9980/qwen3-30b', false],
  ])('%s with %s: %s', (provider, model, local) => {
    expect(isLocal(provider, model)).toBe(local);
  });
});

describe('a local server', () => {
  let handle: (req: IncomingMessage, body: Record<string, unknown>, res: ServerResponse) => void;
  let address: string;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += String(chunk)));
    req.on('end', () => handle(req, JSON.parse(body || '{}') as Record<string, unknown>, res));
  });
  const reply = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status).end(typeof body === 'string' ? body : JSON.stringify(body));
  const answer = { choices: [{ message: { content: '{"a":4}' } }], usage: { total_tokens: 9 } };

  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    address = 'http://127.0.0.1:' + String((server.address() as AddressInfo).port);
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('is asked with the schema, and again without the field it refuses', async () => {
    const seen: Record<string, unknown>[] = [];
    handle = (_, body, res) => {
      seen.push(body);
      if ('chat_template_kwargs' in body) reply(res, 400, 'unknown field');
      else reply(res, 200, answer);
    };
    expect(await setup().models.ask('local', 'm', question, address)).toMatchObject({ answer: { a: 4 }, tokens: 9 });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject({ temperature: 0, response_format: { json_schema: { schema: { type: 'object' } } } });
  });

  it('counts prompt and completion when there is no total', async () => {
    handle = (_, __, res) => reply(res, 200, { ...answer, usage: { prompt_tokens: 2, completion_tokens: 3 } });
    expect((await setup().models.ask('local', 'm', question, address)).tokens).toBe(5);
  });

  it('lists its models', async () => {
    handle = (_, __, res) => reply(res, 200, { data: [{ id: 'one' }, {}] });
    expect(await setup().models.list('local', address)).toEqual({ models: ['one'] });
  });

  it.each([
    ['an error status', 500, 'broken', 'the server answered 500: broken'],
    ['no list', 200, {}, 'no list of models'],
    ['no body', 204, '', 'the server answered 204'],
    ['more than 1 MB', 200, 'x'.repeat(1024 * 1024 + 1), 'more than 1 MB'],
  ])('gives a reason for %s', async (_, status, body, reason) => {
    handle = (__, ___, res) => reply(res, status, body);
    expect(await setup().models.list('local', address)).toEqual({ reason: expect.stringContaining(reason) });
  });

  // In two parts, so that no scanner takes it for a real one. The quote is escaped where a server says it back in JSON.
  const KEY = 'pc"lan' + '-42';

  it('gets the key as a bearer token with every request, and no header without one', async () => {
    const seen: Array<[string, string | undefined]> = [];
    handle = (req, body, res) => {
      seen.push([req.url!, req.headers.authorization]);
      if (req.url === '/v1/models') reply(res, 200, { data: [] });
      else reply(res, 'chat_template_kwargs' in body ? 400 : 200, answer);
    };
    const { models } = setup();
    for (const key of [KEY, null]) {
      await models.list('local', address, key);
      await models.ask('local', 'm', question, address, key);
    }
    const paths = ['/v1/models', '/v1/chat/completions', '/v1/chat/completions'];
    expect(seen).toEqual([...paths.map((path) => [path, 'Bearer ' + KEY]), ...paths.map((path) => [path, undefined])]);
  });

  it.each([
    [401, KEY, 'the server refused the key'],
    [403, KEY, 'the server refused the key'],
    [401, null, 'the server asks for a key'],
    [403, null, 'the server asks for a key'],
  ])('says for %i with the key %s: %s', async (status, key, reason) => {
    handle = (_, __, res) => reply(res, status, 'no entry with ' + KEY);
    const { models } = setup();
    expect(await models.list('local', address, key)).toEqual({ reason });
    await expect(models.ask('local', 'm', question, address, key)).rejects.toThrow(new ModelError(reason, 0));
  });

  it.each<[string, number, unknown]>([
    ['plainly', 500, 'bad key ' + KEY],
    ['in JSON', 500, { error: 'bad key ' + KEY }],
    ['where the line is cut', 500, '-'.repeat(267) + KEY],
    ['as its answer', 200, { choices: [{ message: { content: 'bad key ' + KEY } }] }],
  ])('that says the key back %s does not get it into the reason', async (_, status, body) => {
    handle = (__, ___, res) => reply(res, status, body);
    const error = await setup().models.ask('local', 'm', question, address, KEY).catch((e: unknown) => e as Error);
    expect((error as Error).message).toContain('[hidden]');
    expect((error as Error).message).not.toMatch(/pc|lan/);
  });

  it('that gives no choices is no answer', async () => {
    handle = (_, __, res) => reply(res, 200, {});
    await expect(setup().models.ask('local', 'm', question, address)).rejects.toThrow('not JSON');
  });

  it('that refuses a question says why', async () => {
    handle = (_, __, res) => reply(res, 500, 'out of memory');
    await expect(setup().models.ask('local', 'm', question, address)).rejects.toThrow('out of memory');
  });

  it('is not followed where it redirects', async () => {
    const asked: string[] = [];
    handle = (req, __, res) => {
      asked.push(req.url!);
      res.writeHead(302, { location: address + '/elsewhere' }).end();
    };
    await expect(setup().models.ask('local', 'm', question, address)).rejects.toThrow('the server redirected (302)');
    expect(asked).toEqual(['/v1/chat/completions']);
  });

  it('that hangs is given up on, and stop ends the wait', async () => {
    let asked = 0;
    handle = () => (asked += 1);
    await expect(setup({}, 100).models.ask('local', 'm', question, address)).rejects.toThrow('did not answer in 0.1 s');
    const { models } = setup();
    const waiting = expect(models.ask('local', 'm', question, address)).rejects.toThrow('stopped');
    await vi.waitFor(() => expect(asked).toBe(2));
    await models.stop();
    await waiting;
  });

  it.each([
    ['nothing listens', 'http://127.0.0.1:1', 'could not reach the server'],
    ['the address has a path', 'http://127.0.0.1:1/x', 'host and port only'],
    ['there is no address', null, 'host and port only'],
  ])('gives a reason when %s', async (_, to, reason) => {
    expect(await setup().models.list('local' as Provider, to)).toEqual({ reason: expect.stringContaining(reason) });
  });
});
