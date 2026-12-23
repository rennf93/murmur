// Real opencode and zcode, real plugin, hooks and broker; only the model is scripted, with fixed token counts. Nothing of the user's is
// read or used: each program gets its own HOME under LIVE_DIR. The broker's usage_spent must equal what the server handed out.
//   LIVE_DIR=<empty scratch folder> node scripts/live/usage.mjs opencode|zcode
import { execFile } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { log, REPO, rig, until, verdict, wait } from './lib.mjs';
import { installClient } from '../../dist/install.js';

const cli = process.argv[2];
const ZCODE = '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs';
const handed = []; // one entry per answer: what it said it used, and whether it was asked with tools
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    if (!req.url.endsWith('/chat/completions')) return void res.end(JSON.stringify({ data: [{ id: 'm' }] }));
    const body = JSON.parse(raw);
    const tools = (body.tools ?? []).map((t) => t.function.name);
    const asked = JSON.stringify(body.messages.at(-1));
    const spawner = tools.find((t) => /^(task|agent)$/i.test(t));
    const n = handed.length + 1;
    const usage = { prompt_tokens: 1000 + n, completion_tokens: 50, total_tokens: 1050 + n, prompt_tokens_details: { cached_tokens: 600 } };
    handed.push({ fresh: 450 + n, cached: 600, tools: tools.length });
    const chunk = (choices, extra) => 'data: ' + JSON.stringify({ id: 'x' + n, object: 'chat.completion.chunk', created: 1, model: 'm', choices, ...extra }) + '\n\n';
    const say = (delta, finish) => chunk([{ index: 0, delta, finish_reason: null }]) + chunk([{ index: 0, delta: {}, finish_reason: finish }]);
    const args = { description: 'count', prompt: 'say ok', subagent_type: spawner === 'task' ? 'general' : 'general-purpose' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(spawner && body.messages.at(-1).role === 'user' && asked.includes('use a child')
      ? say({ role: 'assistant', tool_calls: [{ index: 0, id: 'c' + n, type: 'function', function: { name: spawner, arguments: JSON.stringify(args) } }] }, 'tool_calls')
      : say({ role: 'assistant', content: 'ok' }, 'stop'));
    res.end(chunk([], { usage }) + 'data: [DONE]\n\n');
  });
});
await new Promise((ok) => server.listen(Number(process.env.LIVE_PORT ?? 21555), '127.0.0.1', ok));
const url = 'http://127.0.0.1:' + server.address().port + '/v1';

const r = await rig('usage-' + cli);
const home = join(realpathSync(process.env.LIVE_DIR), cli);
const project = join(home, 'project');
const xdg = { XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, 'data'), XDG_STATE_HOME: join(home, 'state'), XDG_CACHE_HOME: join(home, 'cache') };
const json = (path, value) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, JSON.stringify(value, null, 2)));
try {
  mkdirSync(project, { recursive: true });
  await installClient(cli, { home });
  // The programs start hooks and MCP servers with an environment of their own, so the shim names the broker itself.
  writeFileSync(join(r.root, 'bin', 'murmur'), '#!/bin/sh\nMURMUR_HOME=' + JSON.stringify(r.env.MURMUR_HOME) + ' MURMUR_AUTOSTART=0 exec node ' + JSON.stringify(join(REPO, 'bin', 'murmur.js')) + ' "$@"\n');
  chmodSync(join(r.root, 'bin', 'murmur'), 0o755);
  // env -i: the programs get nothing from this shell (no keys, no config paths), only their own scratch HOME.
  const env = { HOME: home, ...xdg, PATH: join(r.root, 'bin') + ':' + join(process.execPath, '..') + ':/usr/bin:/bin', TERM: 'xterm-256color', MURMUR_HOME: r.env.MURMUR_HOME, MURMUR_AUTOSTART: '0' };
  const stored = () => r.db.prepare('SELECT COALESCE(SUM(fresh), 0) AS fresh, COALESCE(SUM(cached), 0) AS cached, COUNT(DISTINCT record) AS records FROM usage_spent').get();
  const prompts = ['say ok', 'use a child to say ok'];
  const answered = async (send) => {
    const before = handed.length;
    await send();
    await until('an answer', () => handed.length > before, 30000);
  };
  if (cli === 'opencode') {
    // opencode installs its plugin package on first start; the copy already on this machine saves that download.
    const modules = join(homedir(), '.config', 'opencode', 'node_modules');
    if (existsSync(modules)) cpSync(modules, join(xdg.XDG_CONFIG_HOME, 'opencode', 'node_modules'), { recursive: true });
    json(join(project, 'opencode.json'), { model: 'scripted/m', small_model: 'scripted/m', share: 'disabled', provider: { scripted: { npm: '@ai-sdk/openai-compatible', options: { baseURL: url, apiKey: 'none' }, models: { m: { name: 'm' } } } } });
    const vars = { ...env, OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' };
    r.tmux('mlU', project, 'env -i ' + Object.entries(vars).map(([k, v]) => k + "='" + v + "'").join(' ') + ' opencode', {});
    await until('the prompt', () => r.pane('mlU', 40).includes('Ask anything'), 120000);
    for (const prompt of prompts) { await answered(() => r.type('mlU', prompt)); await wait(8000); }
    log('\n' + r.pane('mlU', 30));
  } else {
    // zcode makes its own provider file from this older form of its config on first start.
    const config = join(home, '.zcode', 'cli', 'config.json');
    json(config, { ...JSON.parse(readFileSync(config, 'utf8')), model: { main: 'scripted/m' }, provider: { scripted: { kind: 'openai-compatible', options: { baseURL: url, apiKey: 'none' }, models: { m: {} } } } });
    const vars = { ...env, ZCODE_DATA_BASE_DIR: home, ZCODE_STORAGE_DIR: join(home, '.zcode'), ZCODE_MODEL_TELEMETRY_ENABLED: '0',
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: resolve(ZCODE, '../../config/provider/zcode-builtin.json'), ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json') };
    // The desktop app ships no terminal UI, so each turn is one headless run; the second continues the first.
    for (const [i, prompt] of prompts.entries()) {
      const args = [ZCODE, '-p', prompt, '--agent-always-background', 'off', ...(i ? ['--continue'] : [])];
      const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { cwd: project, env: vars, timeout: 90000 });
      log(prompt, '->', (stdout + stderr).trim());
    }
  }
  const sum = (list, k) => list.reduce((total, h) => total + h[k], 0);
  const turns = handed.filter((h) => h.tools);
  await until('stored totals', () => stored().fresh >= sum(turns, 'fresh'), 10000).catch(() => {});
  log('handed out', JSON.stringify(handed), 'sessions', JSON.stringify(r.session(cli)));
  const got = stored();
  verdict([
    ['every answer with tools is stored, fresh and cached apart', turns.length >= 2 && got.fresh === sum(turns, 'fresh') && got.cached === sum(turns, 'cached'), JSON.stringify({ stored: got, turns: { fresh: sum(turns, 'fresh'), cached: sum(turns, 'cached') }, all: { fresh: sum(handed, 'fresh'), cached: sum(handed, 'cached') } })],
  ]);
} finally { r.cleanup(); server.close(); server.closeAllConnections(); }
