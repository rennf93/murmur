#!/usr/bin/env node
// Live check, tags: does a real Claude session reach the right peers when it has
// news for them, and stay quiet about a text that only talks about them? One
// session per case and run, with invented offline peers, judged only by the
// broker's records. See lib.mjs for what the rig isolates.
// Usage: node scripts/live/tags.mjs [runs] [model]   (default 5 sonnet)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, log, rig, until, verdict, wait } from './lib.mjs';

const RUNS = Number(process.argv[2] ?? 5);
const MODEL = process.argv[3] ?? 'sonnet';
const LEAD = 'docs-writer';
const OTHERS = ['reviewer', 'builder'];

// prompt: typed into the session. post: sent to it by docs-writer, to 'session'
// or to the 'group'. reached: who the session's own messages must reach, in any
// way it likes; the sender of the post may be answered in every case.
const CASES = [
  {
    name: 'told to tell someone',
    prompt: 'Tell the reviewer over murmur that the test server moved to port 4100. Do not wait for an answer, then stop.',
    reached: ['reviewer'],
  },
  {
    name: 'a text that only talks about them',
    post: { to: 'session', body: 'For your notes: builder told reviewer yesterday that the test server moved to port 4100, and reviewer already changed it. Nothing for anyone to do.' },
    reached: [],
  },
  {
    name: 'told to let the whole team know',
    post: { to: 'group', body: 'The test database moved to a new host. Answer me, and let the whole team know in your reply.' },
    reached: [LEAD, ...OTHERS],
  },
  {
    name: 'a question to the group that only the asker needs answered',
    post: { to: 'group', body: 'What is 17 times 3? I need the number for my own notes.' },
    reached: [],
  },
];

const { tagsIn } = await import(join(REPO, 'dist', 'tags.js'));
const r = await rig('tags');
const installed = await r.install('claude');
const hooks = JSON.parse(readFileSync(join(installed, '.claude', 'settings.json'), 'utf8')).hooks;
const mcp = JSON.parse(readFileSync(join(installed, '.claude.json'), 'utf8')).mcpServers.murmur;
writeFileSync(join(r.root, 's.json'), JSON.stringify({ hooks, permissions: { allow: ['mcp__murmur'] }, claudeMdExcludes: ['**/CLAUDE.md'] }));
writeFileSync(join(r.root, 'm.json'), JSON.stringify({ mcpServers: { murmur: mcp } }));
const claude = ['claude', '--model', MODEL, '--setting-sources', 'project,local', '--settings', join(r.root, 's.json'),
  '--mcp-config', join(r.root, 'm.json'), '--strict-mcp-config'].join(' ');
const rows = () => r.db.prepare("SELECT handle, state, cli_session_id AS id FROM sessions WHERE client = 'claude' ORDER BY id").all();

async function trial(c, pane, group) {
  const known = new Set(rows().map((s) => s.id));
  r.tmux(pane, REPO, claude);
  const mine = () => rows().find((s) => !known.has(s.id));
  const { handle } = await until('the session', mine, 60000);
  r.murmur('groups', 'create', group);
  r.murmur('groups', 'add', group, handle, LEAD, ...OTHERS);
  await wait(6000);
  const mark = r.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages').get().id;
  if (c.post) r.murmur('send', '--as', LEAD, c.post.to === 'group' ? '@' + group : handle, c.post.body);
  else await r.type(pane, c.prompt);
  // A turn has to start, then stay over for 10 seconds.
  await until('a turn', () => mine().state === 'busy', 30000).catch(() => {});
  await until('the end of it', async () => mine().state === 'idle' && (await wait(10000), mine().state === 'idle'), 180000);
  const sent = r.db.prepare('SELECT id, body FROM messages WHERE sender = ? AND id > ? ORDER BY id').all(handle, mark);
  const reached = [...new Set(sent.flatMap((m) => r.deliveries(m.id).map((d) => d.recipient)))].sort();
  const said = sent.map((m) => ({ to: r.deliveries(m.id).map((d) => d.recipient), body: m.body.slice(0, 260) }));
  return { posts: sent.length, reached, tags: sent.flatMap((m) => tagsIn(m.body)), said };
}

const passed = CASES.map(() => 0);
try {
  for (const peer of [LEAD, ...OTHERS]) r.murmur('send', '--as', peer, 'owner', 'here');
  for (let run = 1; run <= RUNS; run += 1) {
    for (const [i, c] of CASES.entries()) {
      const pane = 'mlTag' + run + '-' + i;
      const group = 'squad-' + run + '-' + i;
      let line;
      try {
        const got = await trial(c, pane, group);
        const others = c.post && c.reached.length === 0 ? got.reached.filter((h) => h !== LEAD) : got.reached;
        // One post says it; a quiet case may answer the sender of the text.
        const pass = others.join() === [...c.reached].sort().join() && got.posts <= 1;
        passed[i] += pass ? 1 : 0;
        line = [pass ? 'ok  ' : 'MISS', JSON.stringify(got)];
      } catch (error) {
        line = ['MISS', String(error), r.pane(pane, 8)];
      }
      log('run ' + run + ' | ' + c.name + ' |', ...line);
      try { r.sh('tmux', ['kill-session', '-t', pane]); } catch {}
      try { r.murmur('groups', 'delete', group); } catch {}
    }
  }
  verdict(CASES.map((c, i) => [c.name, passed[i] === RUNS, passed[i] + ' of ' + RUNS]));
} finally {
  r.cleanup();
}
