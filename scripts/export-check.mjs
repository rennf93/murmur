// Exports from a private broker with invented data and checks the files against its database: node scripts/export-check.mjs
// Needs a build (npm run build), python3 and what chrome.mjs needs.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { Access } from '../dist/access.js';
import { Broker } from '../dist/broker.js';
import { MurmurClient } from '../dist/client.js';
import { ensureHome, getPaths, readToken } from '../dist/config.js';
import { MurmurCore } from '../dist/core.js';
import { startDashboard } from '../dist/dashboard.js';
import { thisMachineRef } from '../dist/machine.js';
import { readProcess } from '../dist/proc.js';
import { Store } from '../dist/store.js';
import { root, withChrome } from './chrome.mjs';

const run = promisify(execFile);
// Invented, and never part of a message, so no file may hold them with --no-paths.
const SECRETS = ['/srv/demo-secret', 'sess-77-secret', 'secret-box', hostname()];
const NAME = 'Ann "the/boss" \\ O\'Hare';
const HOSTILE = [
  '<script>window.hit = 1</script> zebra', '<img src=x onerror="window.hit = 2"> zebra', '</style></title></main> zebra',
  '[zebra](javascript:alert(1)) javascript:alert(2)', '=HYPERLINK("http://example.invalid","zebra")', '+1 zebra', '-2 zebra', '@ben zebra',
  'a NUL \0 here, zebra', 'emoji \u{1F600}\u{1F468}\u200D\u{1F469}\u200D\u{1F467} zebra', '\u05E9\u05DC\u05D5\u05DD \u0645\u0631\u062D\u0628\u0627 zebra',
  'line one, "quoted", zebra\r\nline two\n\n3. three\n\n> said\n```ts\nif (a < b) {}\n```\n## head\n- item **bold** `code` /srv/inside/x.ts',
  'long zebra ' + 'word '.repeat(1100), '<b onclick="x">@team @everyone</b> zebra',
];

const work = mkdtempSync(join(tmpdir(), 'murmur-export-check-'));
const home = join(work, 'home');
const out = join(work, 'out');
mkdirSync(out);
const failures = [];
const passed = [];
const check = (ok, what) => { if (!ok) failures.push(what); };
const started = Date.now();
let broker;
let step;
let store;
const clients = [];
const dashboards = [];

// Also when chrome.mjs gives up and ends the process.
process.on('exit', () => rmSync(work, { recursive: true, force: true, maxRetries: 5 }));

/* ---------- the bus ---------- */

async function seed() {
  const paths = getPaths(home);
  ensureHome(paths);
  store = Store.open(paths.dbPath);
  let now = Date.UTC(2026, 11, 1);
  // Past the rate limit while seeding, and still afterwards: every export then reads the same ages.
  step = 61_000;
  const core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} }, () => (now += step), undefined, 'boot-bus');
  store.upsertPeer('sam', null, null, true, now);
  broker = await Broker.start({ paths, store, core });
  const token = readToken(paths);
  for (const [handle, pid] of [['ann', 4101], ['ben', 4102]]) {
    const client = await MurmurClient.connect({ socketPath: paths.socketPath, token });
    clients.push(client);
    await client.request({ type: 'session', event: 'session-start', client: 'claude', cliSessionId: 'sess-77-secret-' + handle, handle,
      cwd: '/srv/demo-secret/' + handle + '/projects/a-rather-long-folder-name/checkout-of-it', host: { hostPid: pid, hostStart: 'S', machine: '11111111-2222-3333-4444-555555555555', machineName: 'secret-box' } });
  }
  core.register({ handle: 'ann', display: NAME, role: 'lead' });
  core.register({ handle: 'cat' });
  // A handle every JavaScript object has something under.
  core.register({ handle: 'constructor' });
  core.groups('create', 'crew');
  core.groups('add', 'crew', ['ann', 'ben']);
  const db = new Database(paths.dbPath);
  const send = (from, body, more = {}) => {
    const { result } = core.send(from, { threadId: null, to: [from === 'ann' ? 'ben' : 'ann'], body, ...more });
    db.exec("UPDATE deliveries SET state = 'acknowledged'");
    return result;
  };
  // One conversation that fills a thread and goes on in another.
  const first = send('ann', 'Plan the export zebra', { to: ['crew'], kind: 'decision' });
  let threadId = first.threadId;
  core.updateThread('sam', { threadId, name: 'Export </title><img src=x> "plan"' });
  HOSTILE.forEach((body, i) => { threadId = send(i % 2 ? 'ben' : 'ann', body, { threadId, references: ['<img src=x onerror=alert(3)>', 'r' + i] }).threadId; });
  threadId = send('constructor', 'from constructor zebra', { threadId, to: ['ann'] }).threadId;
  for (let i = 0; i < 500; i++) threadId = send(i % 2 ? 'ben' : 'ann', 'step ' + i + ' of the plan', { threadId }).threadId;
  send('ben', 'Pivot: one file instead zebra', { threadId, kind: 'pivot', supersedes: first.messageId });
  core.reply('ann', { messageId: first.messageId + 1, body: 'agreed zebra', verdict: 'agree' });
  db.exec("UPDATE deliveries SET state = 'acknowledged'");
  // A thread that began inside it, and one of its own.
  send('ben', 'Side question about t' + first.threadId + ' zebra', { newThread: true, references: ['t' + first.threadId] });
  send('sam', 'Unrelated note zebra', { to: ['cat'], newThread: true });
  // Left unanswered for an hour, so that health has someone waiting.
  core.send('ann', { threadId: null, to: ['cat'], body: 'Which port is it?', kind: 'question', newThread: true });
  step = 3_600_000;
  core.register({ handle: 'cat' });
  step = 0;
  // Usage is counted from the first thing murmur served: ann looks the thread up.
  await clients[0].request({ type: 'thread', threadId: first.threadId, sinceSeq: null, full: true });
  const spent = (ago, fresh) => ({ day: new Date(now - ago * 86_400_000).toISOString().slice(0, 10), fresh, cached: fresh * 3, intro: 0 });
  await clients[0].request({ type: 'usage', report: { record: 'r1', model: '<b>model</b>', days: [spent(1, 9000), spent(0, 4200)] } });
  db.close();
  return {
    first: first.threadId, last: threadId, token,
    // A session this process is the host of, so that the command run from here speaks as it, with a message waiting.
    async announce() {
      const client = await MurmurClient.connect({ socketPath: paths.socketPath, token });
      clients.push(client);
      await client.request({ type: 'session', event: 'session-start', client: 'claude', cliSessionId: 'sess-77-secret-exporter', handle: 'exporter',
        cwd: '/srv/demo-secret/exporter', host: { hostPid: process.pid, hostStart: readProcess(process.pid).start, ...thisMachineRef() } });
      step = 1000;
      core.send('sam', { threadId: null, to: ['exporter'], body: 'waiting for you zebra', kind: 'question', newThread: true });
    },
  };
}

/* ---------- the exports ---------- */

async function cli(...args) {
  const env = { ...process.env, MURMUR_HOME: home, MURMUR_AUTOSTART: '0' };
  delete env.MURMUR_HANDLE;
  const { stdout } = await run(process.execPath, [join(root, 'bin/murmur.js'), 'export', ...args], { env, cwd: out });
  return stdout.trim().split('\n');
}

async function exportAll(ids) {
  const to = (name) => ['--out', join(out, name)];
  // CSV and SVG of several tables are a folder.
  const named = (what, as) => what + (as === 'html' || as === 'json' ? '.' : '-') + as;
  const jobs = [
    ...['html', 'json'].flatMap((as) => [
      ['thread', String(ids.first), '--as', as, ...to('thread.' + as)], ['group', 'crew', '--as', as, ...to('group.' + as)],
      ['session', 'ann', '--as', as, ...to('session.' + as)], ['session', 'ann', '--no-paths', '--as', as, ...to('nopaths-session.' + as)],
    ]),
    ...['html', 'json', 'csv'].flatMap((as) => [
      ['search', 'zebra', '--as', as, ...to('search.' + as)], ['sessions', '--as', as, ...to('sessions.' + as)],
      ['sessions', '--no-paths', '--as', as, ...to('nopaths-sessions.' + as)],
    ]),
    ...['html', 'json', 'csv', 'svg'].map((as) => ['usage', '--as', as, ...to(named('usage', as))]),
    ...['html', 'json', 'csv'].flatMap((as) => ['groups', 'health', 'map'].map((what) => [what, '--as', as, ...to(named(what, as))])),
    ['health', '--no-paths', ...to('nopaths-health.html')], ['all', ...to('all')], ['all', '--no-paths', ...to('nopaths-all')],
  ];
  const at = jobs[Symbol.iterator]();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const job of at) await cli(...job);
  }));
  passed.push(jobs.length + ' exports ran');
}

const filesIn = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

/* ---------- 0: what an export changes in the database ---------- */

// What a registration itself writes: that the session was seen, and that it is not archived.
const MAY_CHANGE = ['peers.last_seen_at', 'peers.archived_at'];

function tables() {
  const names = rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => t.name);
  return Object.fromEntries(names.map((name) => [name, rows('SELECT * FROM "' + name + '"')]));
}

async function checkUnchanged(ids) {
  await ids.announce();
  const before = tables();
  const asked = [['thread', String(ids.first)], ['session', 'ann'], ['session', 'exporter'], ['sessions'], ['groups']];
  const file = (args) => join(out, 'agent-' + args.join('-') + '.html');
  for (const args of asked) await cli(...args, '--out', file(args));
  const after = tables();
  const own = readFileSync(file(['session', 'exporter']), 'utf8');
  check(own.includes('<td data-l="First line">waiting for you zebra</td>'), 'the session\'s own export lacks what waits for it');
  check(readFileSync(file(['session', 'ann']), 'utf8').includes('Only the owner can read what waits for another session.'),
    'another session\'s export inside a session has no note on what waits for it');
  const changed = new Set();
  for (const [name, was] of Object.entries(before)) {
    check(after[name].length === was.length, name + ': ' + was.length + ' rows before an export in a session, ' + after[name].length + ' after');
    was.forEach((row, i) => {
      for (const [column, value] of Object.entries(row)) {
        if (JSON.stringify(value) !== JSON.stringify(after[name][i]?.[column])) {
          changed.add(name + '.' + column + (name === 'peers' && row.handle !== 'exporter' ? ' of ' + row.handle : ''));
        }
      }
    });
  }
  const other = [...changed].filter((c) => !MAY_CHANGE.includes(c));
  check(other.length === 0, 'an export inside a session changed ' + other.slice(0, 5).join(', '));
  check(changed.has('peers.last_seen_at'), 'the exports did not speak as the session');
  passed.push(asked.length + ' exports inside an agent\'s session changed, of ' + Object.keys(before).length + ' tables, only ' + [...changed].join(', ')
    + ' (allowed: ' + MAY_CHANGE.join(', ') + ')');
}

/* ---------- 1: the texts, against the database ---------- */

const rows = (sql, ...args) => {
  const db = new Database(getPaths(home).dbPath, { readonly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
};

// What each export should hold, read from the database itself.
function expected(ids) {
  const all = rows('SELECT id, thread_id AS threadId, body FROM messages ORDER BY id');
  const chain = [ids.first, ids.last];
  const group = rows("SELECT id FROM threads WHERE group_name = 'crew'").map((t) => t.id);
  const inside = rows('SELECT id FROM threads WHERE parent IN (' + group.join() + ')').map((t) => t.id);
  const of = (threads) => all.filter((m) => threads.includes(m.threadId));
  const thread = of(chain);
  check(chain[0] !== chain[1] && thread.length > 500, 'the data has no chain of two threads with more than 500 messages');
  return {
    all, thread, group: of([...chain, ...group, ...inside]),
    search: all.filter((m) => m.body.includes('zebra')),
  };
}

const same = (got, want, what) => {
  const map = new Map(want.map((m) => [m.id, m.body]));
  const bad = got.filter((m) => map.get(m.id) !== m.body).map((m) => 'm' + m.id);
  check(got.length === want.length && new Set(got.map((m) => m.id)).size === want.length,
    what + ': ' + got.length + ' messages, the database has ' + want.length);
  check(bad.length === 0, what + ': ' + bad.length + ' texts differ from the database, first ' + bad.slice(0, 3).join(' '));
  passed.push(what + ': ' + got.length + ' of ' + want.length + ' messages');
};
const json = (name) => JSON.parse(readFileSync(join(out, name), 'utf8'));
const messagesOf = (report) => report.parts.filter((p) => p.kind === 'talk').flatMap((p) => p.threads.flatMap((t) => t.messages));
const searchRows = (report) => report.parts[0].rows.map((r) => ({ id: r[0], body: r[8] }));

function checkJson(want) {
  same(messagesOf(json('thread.json')), want.thread, 'thread.json');
  same(messagesOf(json('group.json')), want.group, 'group.json');
  same(searchRows(json('search.json')), want.search, 'search.json');
  same(filesIn(join(out, 'all')).filter((f) => /thread-.*\.json$/.test(f)).flatMap((f) => messagesOf(JSON.parse(readFileSync(f, 'utf8')))),
    want.all, 'all/*.json');
}

// Marks and white space out of both: list numbers and the word after a fence stay, as text.
const plain = (text) => text.replaceAll('\0', '\uFFFD').replace(/^([ \t>]*)(\d+)[.)](?=\s)/gm, '$1$2').replace(/[`*>#\-\u2022\s]/g, '');

/* ---------- 2: Chrome, from disk, with the network off ---------- */

// Runs in the page.
const LOOK = `(() => {
  const said = (node) => node.nodeType === 3 ? node.data : (node.tagName === 'LI' && node.hasAttribute('value') ? node.getAttribute('value') : '')
    + [...node.childNodes].map(said).join('');
  return {
    messages: [...document.querySelectorAll('article.msg')].map((a) => ({ id: Number(a.id.slice(1)), body: said(a.querySelector('.prose')) })),
    hits: [...document.querySelectorAll('tr')].flatMap((tr) => {
      const [id, text] = ['Message', 'Text'].map((l) => tr.querySelector('td[data-l="' + l + '"]'));
      return id && text ? [{ id: Number(id.textContent), body: text.textContent }] : [];
    }),
    heads: [...document.querySelectorAll('th')].map((th) => th.textContent),
    linked: [...new Set([...document.querySelectorAll('a[href*="."]')].map((a) => a.textContent))].sort(),
    cells: [...document.querySelectorAll('table')].map((t) => [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent))),
    foreign: document.querySelectorAll('script, img, iframe, object, embed, link, base, form, [onerror], [onclick], [onload]').length,
    styles: document.querySelectorAll('style').length,
    links: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter((h) => !/^(#[mt]\\d+|[a-z0-9-]+\\.(html|json|csv))$/.test(h)),
    hit: window.hit ?? null,
    wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`;

async function open({ newPage, listeners }, file, width, look = LOOK, media = 'screen') {
  const { sessionId, page, close } = await newPage();
  const url = pathToFileURL(file).href;
  const problems = [];
  let loaded;
  const load = new Promise((done) => { loaded = done; });
  const listen = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Page.loadEventFired') loaded();
    if (m.method === 'Network.requestWillBeSent' && m.params.request.url !== url) problems.push('request ' + m.params.request.url);
    if (m.method === 'Runtime.exceptionThrown') problems.push('exception');
    if (m.method === 'Runtime.consoleAPICalled') problems.push('console ' + m.params.type);
    if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) problems.push(m.params.entry.text);
  };
  listeners.add(listen);
  for (const domain of ['Network', 'Log']) await page(domain + '.enable');
  await page('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 });
  await page('Emulation.setEmulatedMedia', { media });
  await page('Page.navigate', { url });
  await load;
  const { result } = await page('Runtime.evaluate', { expression: look, returnByValue: true });
  listeners.delete(listen);
  await close();
  return { ...result.value, problems };
}

async function checkHtml(devtools, want) {
  const files = filesIn(out).filter((f) => f.endsWith('.html'));
  const seen = new Map();
  const pages = new Map();
  const at = files[Symbol.iterator]();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const file of at) {
      const name = file.slice(out.length + 1);
      const found = await open(devtools, file, 320);
      seen.set(name, found.messages);
      pages.set(name, found);
      if (name === 'search.html') seen.set('hits', found.hits);
      check(found.problems.length === 0, name + ': ' + found.problems.slice(0, 3).join(', '));
      check(found.foreign === 0 && found.hit === null, name + ': ' + found.foreign + ' elements an export never writes, script ran: ' + found.hit);
      check(found.styles === 1, name + ': ' + found.styles + ' style elements');
      check(found.links.length === 0, name + ': links ' + found.links.slice(0, 3).join(' '));
      check(found.wide <= 0, name + ': ' + found.wide + ' px wider than 320');
    }
  }));
  passed.push(files.length + ' HTML files opened in Chrome, offline, at 320 px');
  const shown = (got, wanted, what) => same(got.map((m) => ({ id: m.id, body: plain(m.body) })),
    wanted.map((m) => ({ id: m.id, body: plain(m.body) })), what);
  shown(seen.get('thread.html'), want.thread, 'thread.html');
  shown(seen.get('group.html'), want.group, 'group.html');
  shown([...seen].filter(([name]) => name.startsWith('all/murmur-thread-')).flatMap(([, messages]) => messages), want.all, 'all/*.html');
  shown(seen.get('hits'), want.search, 'search.html');
  checkNumbers(pages);
  checkIndex(pages.get('all/index.html'));
}

// Numbers have their thousands separated, ids do not; the JSON of the same export says which column is which.
function checkNumbers(pages) {
  const counts = { number: 0, id: 0, grouped: 0 };
  for (const name of ['search', 'sessions', 'groups', 'health', 'usage']) {
    const sheets = json(name + '.json').parts.filter((p) => p.kind === 'sheet' && p.rows.length > 0);
    const { cells } = pages.get(name + '.html');
    check(cells.length === sheets.length, name + '.html: ' + cells.length + ' tables, ' + sheets.length + ' in the JSON');
    sheets.forEach((sheet, i) => sheet.rows.forEach((row, r) => row.forEach((v, c) => {
      const { type, name: column } = sheet.columns[c];
      if (v === null || (type !== 'number' && type !== 'id')) return;
      const want = type === 'id' ? String(v) : v.toLocaleString('en-US');
      counts[type] += 1;
      if (want.includes(',')) counts.grouped += 1;
      check(cells[i]?.[r]?.[c] === want, name + '.html: ' + column + ' is "' + cells[i]?.[r]?.[c] + '", not "' + want + '"');
    })));
  }
  check(counts.grouped > 0 && counts.id > 0, 'no number of four digits or no id to check');
  passed.push(counts.number + ' numbers (' + counts.grouped + ' with separators) and ' + counts.id + ' ids are written as their kind says');
}

function checkIndex(index) {
  const heads = ['Title', 'Group', 'Messages', 'Last message', 'HTML', 'JSON', 'Table', 'CSV', 'JSON'];
  check(index.heads.join() === heads.join(), 'index.html: columns ' + index.heads.join(', '));
  check(index.linked.join() === 'CSV,HTML,JSON', 'index.html: links are called ' + index.linked.slice(0, 5).join(', '));
  passed.push('index.html has the columns ' + heads.slice(0, 6).join(', ') + ' and links called HTML, CSV and JSON');
}

/* ---------- 2b: the pages at other widths, and on paper ---------- */

// One line box for every word of every header that is shown, no page wider than its window, and which tables are a stack of cards.
const HEADS = `(() => {
  const broken = [];
  let words = 0;
  for (const th of document.querySelectorAll('th')) {
    if (!th.getClientRects().length) continue;
    for (const m of th.textContent.matchAll(/\\S+/g)) {
      const range = document.createRange();
      range.setStart(th.firstChild, m.index);
      range.setEnd(th.firstChild, m.index + m[0].length);
      words += 1;
      if (range.getClientRects().length !== 1) broken.push(m[0]);
    }
  }
  // In a cell a short word stays whole too, where it has no hyphen and no tag: a line may end there.
  for (const td of document.querySelectorAll('td:not(.long)')) {
    const node = td.firstChild;
    if (node?.nodeType !== 3) continue;
    for (const m of node.data.matchAll(/\\S+/g)) {
      if (m[0].length > 16 || /[-<]/.test(m[0]) && !/^\\d{4}-/.test(m[0])) continue;
      const range = document.createRange();
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      if (range.getClientRects().length > 1) broken.push(m[0]);
    }
  }
  // A time stays on one line.
  for (const td of document.querySelectorAll('td.t')) {
    const range = document.createRange();
    range.selectNodeContents(td);
    if (range.getClientRects().length > 1) broken.push(td.textContent);
  }
  const tables = [...document.querySelectorAll('table')].map((t) => ({ columns: t.tHead.rows[0].cells.length, cards: !t.tHead.getClientRects().length }));
  return { words, broken, tables, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
})()`;
// 718: what is left of the width of A4 paper.
const SIZES = [[600, 'screen'], [679, 'screen'], [680, 'screen'], [1000, 'screen'], [1199, 'screen'], [1200, 'screen'], [1440, 'screen'], [718, 'print']];

async function checkHeaders(devtools) {
  const counted = [];
  for (const file of ['all/index.html', 'sessions.html', 'session.html', 'group.html', 'overview.html', 'health.html', 'usage.html']) {
    const most = [];
    for (const [width, media] of SIZES) {
      const where = file + ' at ' + width + (media === 'print' ? ' on paper' : ' px');
      const found = await open(devtools, join(out, file), width, HEADS, media);
      check(found.broken.length === 0, where + ': broken inside a word: ' + found.broken.slice(0, 5).join(', '));
      check(found.wide <= 0, where + ': scrolls sideways by ' + found.wide + ' px');
      for (const { columns, cards } of found.tables) {
        const small = columns > 8 ? width < 1200 : width < 680;
        check(cards === small, where + ': a table of ' + columns + ' columns is ' + (cards ? '' : 'not ') + 'a stack of cards');
      }
      most.push(found.words);
    }
    check(most.at(-2) > 0, file + ': no header was measured: ' + most.join(', '));
    counted.push(file + ' ' + most.join('/'));
  }
  passed.push('no header word or short cell word broken and no page wider than its window at ' + SIZES.map(([w]) => w).join(', ')
    + ' (paper) px, and only the right tables are cards; header words: ' + counted.join(', '));
}

/* ---------- 2c: the charts, for 1 to 400 days ---------- */

const CHART = `(() => {
  const shown = [...document.querySelectorAll('svg')].filter((svg) => svg.getClientRects().length);
  const bad = [];
  let smallest = 1000;
  for (const svg of shown) {
    const frame = svg.getBoundingClientRect();
    const texts = [...svg.querySelectorAll('text')].map((t) => ({ said: t.textContent, box: t.getBoundingClientRect(),
      size: parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM().a }));
    texts.forEach((a, i) => {
      smallest = Math.min(smallest, a.size);
      if (a.box.left < frame.left - 0.5 || a.box.right > frame.right + 0.5) bad.push('cut off: ' + a.said);
      for (const b of texts.slice(i + 1)) {
        if (Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 0.5
          && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 0.5) bad.push(a.said + ' on ' + b.said);
      }
    });
  }
  return { drawings: shown.map((svg) => svg.viewBox.baseVal.width), smallest, bad };
})()`;

async function checkCharts(devtools) {
  const [{ toHtml }, charts] = await Promise.all(['export-html.js', 'export-charts.js'].map((f) => import(pathToFileURL(join(root, 'dashboard', f)).href)));
  const parts = [{ label: 'With SendMessage, one message for each reader', value: 123_456_789 }, { label: 'murmur itself', value: -5 }, { label: 'none', value: null }];
  const smallest = [];
  for (const n of [1, 7, 31, 90, 400]) {
    // Across a new year, the first tenth before counting began, and single days without a number after it.
    const days = Array.from({ length: n }, (_, i) => ({
      day: new Date(Date.UTC(2025, 11, 1) + i * 86_400_000).toISOString().slice(0, 10),
      fresh: (n > 1 && i < n / 10) || i % 9 === 4 || i % 9 === 5 && i % 2 ? null : 1000 + (i * 7919) % 90_000,
    }));
    const since = days[Math.ceil(n / 10) % n].day;
    const file = join(work, 'chart-' + n + '.html');
    const chart = (title, svg, narrow) => ({ kind: 'chart', title, svg, narrow });
    writeFileSync(file, toHtml({ title: 'Charts', madeAt: 0, version: '0', parts: [
      chart('Days', charts.daysSvg(days, since), charts.partsSvg(charts.dayRows([...days].reverse(), since), 'light', 360)),
      chart('Parts', charts.partsSvg(parts), charts.partsSvg(parts, 'light', 360)),
    ] }));
    for (const [width, media] of [[320, 'screen'], ...SIZES]) {
      const where = n + ' days at ' + width + (media === 'print' ? ' on paper' : ' px');
      const found = await open(devtools, file, width, CHART, media);
      const want = width < 600 ? 360 : 880;
      check(found.drawings.join() === want + ',' + want, where + ': drawings of width ' + found.drawings.join(' and ') + ' are shown');
      check(found.bad.length === 0, where + ': ' + found.bad.slice(0, 3).join(', '));
      if (width >= 600) check(found.smallest >= 10, where + ': text of ' + found.smallest.toFixed(1) + ' px');
      if (width === 600) smallest.push(found.smallest);
    }
  }
  passed.push('charts of 1, 7, 31, 90 and 400 days at 320 to 1440 px and on paper: the narrow drawing below 600 px, else the wide one, '
    + 'no label on another or cut off; smallest text at 600 px ' + Math.min(...smallest).toFixed(1) + ' px');
}

/* ---------- 3 and 4: Python reads the CSV and the SVG ---------- */

// Every CSV against the sheet of the same export as JSON; every SVG as XML.
const PYTHON = `
import csv, json, re, sys, glob, os, xml.dom.minidom
out, bad, counts = sys.argv[1], [], {'csv': 0, 'rows': 0, 'svg': 0}
slug = lambda s: re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')
def sheets(path):
    return [p for p in json.load(open(path, encoding='utf-8'))['parts'] if p['kind'] == 'sheet']
def compare(path, sheet):
    with open(path, encoding='utf-8-sig', newline='') as f:
        got = list(csv.reader(f, strict=True))
    want = [[c['name'] for c in sheet['columns']]]
    for row in sheet['rows']:
        cells = []
        for v in row:
            if v is None: cells.append('')
            elif isinstance(v, str): cells.append(("'" if v[:1] in tuple('=+-@\\t\\r') else '') + v.replace('\\0', '\\ufffd'))
            else: cells.append(str(v))
        want.append(cells)
    name = os.path.relpath(path, out)
    counts['csv'] += 1
    counts['rows'] += len(got) - 1
    if got != want: bad.append(name + ': Python reads other rows than the JSON export has')
    types = [c['type'] for c in sheet['columns']]
    runs = sum(1 for row in got[1:] for v, t in zip(row, types) if t != 'number' and v[:1] in tuple('=+-@\\t\\r'))
    if runs: bad.append(name + ': %d text cells begin with a character a spreadsheet runs' % runs)
for what in ('search', 'sessions', 'nopaths-sessions'):
    compare(os.path.join(out, what + '.csv'), sheets(os.path.join(out, what + '.json'))[0])
for what in ('usage', 'groups', 'health', 'map'):
    whole = sheets(os.path.join(out, what + '.json'))
    for path in glob.glob(os.path.join(out, what + '-csv', '*.csv')):
        part = os.path.basename(path)[len('murmur-' + what + '-'):-len('-2026-00-00.csv')]
        compare(path, next(s for s in whole if slug(s['title']) == part))
for path in glob.glob(os.path.join(out, 'all', '*.csv')):
    compare(path, sheets(path[:-3] + 'json')[0])
for path in glob.glob(os.path.join(out, '**', '*.svg'), recursive=True):
    xml.dom.minidom.parse(path)
    counts['svg'] += 1
print(json.dumps({'bad': bad, 'counts': counts}))
`;

async function checkFiles() {
  const { stdout } = await run('python3', ['-I', '-c', PYTHON, out]);
  const { bad, counts } = JSON.parse(stdout);
  failures.push(...bad);
  check(counts.csv > 10 && counts.svg === 3, 'too few files: ' + counts.csv + ' CSV, ' + counts.svg + ' SVG');
  passed.push('Python read ' + counts.csv + ' CSV files with ' + counts.rows + ' rows back, and parsed ' + counts.svg + ' SVG files as XML');
}

// Forms a program other than a browser draws black, empty or not at all.
const BROWSER_ONLY = /var\(|rgba\(|oklch\(|color-mix\(|paint-order|(?:width|height)="[^"]*%/;
/** An SVG the command or a button wrote, as plain SVG 1.1. */
const plainSvg = (text, what) => check(!BROWSER_ONLY.test(text), what + ': holds "' + BROWSER_ONLY.exec(text)?.[0] + '"');

function checkNames() {
  for (const file of filesIn(out).filter((f) => f.endsWith('.svg'))) plainSvg(readFileSync(file, 'utf8'), file.slice(out.length + 1));
  const bad = filesIn(out).filter((f) => readFileSync(f, 'utf8').includes('[native code]'));
  check(bad.length === 0, bad.length + ' files print a function where a name belongs, first ' + basename(bad[0] ?? ''));
  check(readFileSync(join(out, 'thread.html'), 'utf8').includes('<b>constructor</b> <time>'), 'thread.html: the sender constructor is not named');
  passed.push('a sender called constructor is named so in thread.html, and no file holds [native code]');
}

/* ---------- 5: --no-paths ---------- */

function checkNoPaths() {
  const left = filesIn(out).filter((f) => f.slice(out.length + 1).startsWith('nopaths-'));
  for (const file of left) {
    const text = readFileSync(file, 'utf8');
    for (const secret of SECRETS) check(!text.includes(secret), file.slice(out.length + 1) + ': holds "' + secret + '" with --no-paths');
  }
  // The same data with paths, so that the search above is one that can find them.
  const full = readFileSync(join(out, 'sessions.json'), 'utf8');
  check(SECRETS.slice(0, 3).every((s) => full.includes(s)), 'sessions.json lacks the folder, session id or machine the check looks for');
  passed.push(left.length + " --no-paths files hold no folder, session id, machine name or this computer's name");
}

/* ---------- 6: every panel and number of a page is in the file saved there ---------- */

// Per page and title (# marks a number tile): the part of the file that holds it, with the column of a number, or why there is none.
const numbers = (part, columns) => Object.fromEntries(Object.entries(columns).map(([tile, column]) => ['# ' + tile, [part, column]]));
const PANELS = {
  overview: {
    ...numbers('Overview numbers', { 'Need you': 'Need you', 'Working now': 'Working now', 'Waiting on each other': 'Waiting on each other',
      Problems: 'Problems' }),
    'Needs attention': ['Needs attention'], 'Since you left': ['Since you left'], Groups: ['Groups'], 'Right now': ['Right now'],
    'Usage, last 14 days': ['New tokens per day'],
  },
  usage: {
    ...numbers('Usage numbers', { 'New tokens': 'New', 'Read again from cache': 'From cache', 'Read through murmur': 'Through murmur (estimate)',
      'Left out by murmur': 'Left out (estimate)' }),
    'murmur or SendMessage': ['murmur or SendMessage'], 'New tokens per day': ['New tokens per day'],
    'Left out by murmur': ['Left out by murmur, part by part (tokens, estimate)'],
    'The same conversations, other ways': ['The same conversations, other ways (tokens, estimate)'], 'By session': ['By session'],
  },
  health: {
    ...numbers('Health numbers', { Broker: 'Version', 'Waiting to be delivered': 'Waiting to be delivered', Refused: 'Refused' }),
    '# Machines': ['Machines'], Machines: ['Machines'], 'Who is waiting on whom': ['Who is waiting'], 'Close to a limit': ['Close to a limit'],
    'Waiting to be delivered': ['Waiting to be delivered'], 'Refused messages': ['Refused'],
  },
  'map?period=all': { Sessions: ['Map sessions'], Groups: 'the Groups export has the groups' },
  sessions: { 'All sessions': ['Sessions'] },
  groups: { 'All groups': ['Groups'] },
  'session/ann': { Unanswered: ['Unanswered'], Details: ['Details'], Groups: ['Groups'], Threads: ['Threads'] },
  'group/crew/threads': { Threads: ['Threads'] },
  'group/crew/conversation': {},
  'group/crew/decisions': { Decisions: ['Decisions'] },
  'group/crew/members': { Members: ['Members'] },
  'group/crew/settings': {},
  // A panel for each thread with hits, headed by its title.
  'search?q=zebra&sort=new': { 'Export </title><img src=x> "plan"': ['Messages'], 'Side question about t1 zebra': ['Messages'],
    'Unrelated note zebra': ['Messages'] },
};
const SAVES = { overview: 'the overview', usage: 'usage', health: 'the health page', 'map?period=all': 'the map', sessions: 'the sessions',
  groups: 'the groups', 'session/ann': 'this session', 'search?q=zebra&sort=new': 'the search' };
const TITLES = `[...document.querySelectorAll('section.panel, .kpi')].filter((n) => n.getClientRects().length).map((n) => (n.matches('.kpi')
  ? '# ' + n.querySelector('small').textContent : n.querySelector('h2')?.textContent || n.getAttribute('aria-label') || '').trim())`;

async function checkPanels({ page, go, grab }) {
  let found = 0;
  for (const [address, table] of Object.entries(PANELS)) {
    const what = SAVES[address] ?? 'this group';
    await go(address);
    await until(page, 'the button of ' + address, `!!document.querySelector('${button(what)}')?.getClientRects().length`);
    let titles = [];
    // A panel comes with its answer; one that never comes is reported below.
    for (let i = 0; i < 80; i++) {
      await later(25);
      titles = (await page('Runtime.evaluate', { expression: TITLES, returnByValue: true })).result.value;
      if (Object.keys(table).every((title) => titles.includes(title))) break;
    }
    const { parts } = JSON.parse((await grab(what, 'JSON')).text);
    for (const title of titles) check(Object.hasOwn(table, title), address + ': the table of export-check has no "' + title + '"');
    for (const [title, where] of Object.entries(table)) {
      check(titles.includes(title), address + ': no "' + title + '" is shown, though the table of export-check has it');
      if (typeof where === 'string') continue;
      const [name, column] = where;
      const part = parts.find((p) => p.title === name);
      check(!!part && (!column || part.columns.some((c) => c.name === column)),
        address + ': "' + title + '" is in no part "' + name + '"' + (column ? ' with a column "' + column + '"' : ''));
    }
    found += titles.length;
  }
  passed.push(found + ' panels and numbers of ' + Object.keys(PANELS).length + ' pages are in the file saved there, or have a reason');
}

/* ---------- 7: the buttons of the dashboard, against what the command writes ---------- */

const later = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(page, what, expression) {
  for (let i = 0; i < 200; i++) {
    const { result } = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.value) return result.value;
    await later(25);
  }
  throw new Error('the dashboard: ' + what + ' did not happen');
}
const press = (page, selector) => until(page, 'pressing ' + selector,
  `(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || !b.getClientRects().length) return false; b.click(); return true; })()`);
const button = (what) => `[data-k="dl:${what}"]`;
const itemOf = (label) => `[...document.querySelectorAll('.menu:not(.out) .mi')].find((b) => b.querySelector('.mi-l').textContent === ${JSON.stringify(label)})`;
const choose = (page, label) => until(page, 'choosing ' + label, `(() => { const b = ${itemOf(label)}; b?.click(); return !!b; })()`);
const toastSays = (page, what, text) => until(page, what, `[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(${JSON.stringify(text)}))`);

// Every name a file has for the moment it was made.
const timeless = (text) => text.replaceAll(/"madeAt": ?"?[^",\n]+"?/g, 'madeAt').replaceAll(/Made [^<]*/g, 'Made');
const sameFile = (got, wanted, what, anyOrder) => {
  const [a, b] = [got, wanted].map((t) => (anyOrder ? timeless(t).split('\n').sort().join('\n') : timeless(t)));
  if (a === b) return;
  let at = 0;
  while (a[at] === b[at]) at++;
  check(false, what + ': differs at ' + at + ': "' + a.slice(at - 40, at + 60) + '" is not "' + b.slice(at - 40, at + 60) + '"');
};

async function checkButtons(devtools, ids, want) {
  const client = await MurmurClient.connect({ socketPath: getPaths(home).socketPath, token: ids.token });
  clients.push(client);
  await client.request({ type: 'register', owner: true, clientKind: 'cli', ancestors: [], ...thisMachineRef() });
  // A visit an hour ago, so that Overview has a "Since you left".
  new Access(home, { now: () => Date.now() - 3_600_000 }).visit();
  const access = new Access(home);
  const dashboard = await startDashboard(client, { port: 0, access, busToken: ids.token });
  dashboards.push(dashboard);
  const down = join(work, 'down');
  mkdirSync(down);
  const base = 'http://127.0.0.1:' + String(dashboard.port) + '/';
  const { page, close } = await devtools.newPage();
  await page('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down });
  const go = async (address) => {
    await page('Page.navigate', { url: base + address });
    await until(page, 'loading ' + address, `location.pathname === ${JSON.stringify('/' + address.split(/[?#]/)[0])} && document.readyState === 'complete'`);
  };
  /** The one file the browser saves. */
  const saved = async (what) => {
    for (let i = 0; i < 400; i++) {
      // Chrome holds the name with an empty file while it writes beside it, and puts its own packages here too.
      const names = readdirSync(down).filter((n) => n.startsWith('murmur-'));
      if (names.length === 1 && !names[0].endsWith('.crdownload') && statSync(join(down, names[0])).size) {
        const bytes = readFileSync(join(down, names[0]));
        rmSync(join(down, names[0]));
        return { name: names[0], bytes, text: bytes.toString() };
      }
      await later(25);
    }
    throw new Error('the dashboard: no file for ' + what);
  };
  let count = 0;
  const grab = async (what, format) => {
    await press(page, button(what));
    await choose(page, format);
    return saved(what + ' as ' + format);
  };
  // A PNG says its size in its first chunk, IHDR.
  const twice = (png, svg, what) => {
    const size = /<svg[^>]*? width="(\d+)" height="(\d+)"/.exec(svg);
    const got = png.subarray(12, 16).toString() === 'IHDR' && [png.readUInt32BE(16), png.readUInt32BE(20)].join('x');
    check(size && got === [2 * size[1], 2 * size[2]].join('x'), what + ': the PNG is ' + got + ', the SVG ' + size?.slice(1).join('x'));
  };
  const exports = async (what, format, wanted, anyOrder) => {
    await press(page, button(what));
    await choose(page, format);
    const got = await saved(what + ' as ' + format);
    sameFile(got.text, readFileSync(resolve(out, wanted), 'utf8'), 'the button "' + what + '" as ' + format + ' against ' + wanted, anyOrder);
    check(/^murmur-[\w-]+-\d{4}-\d\d-\d\d\.(html|csv|json)$/.test(got.name), 'a file is called ' + got.name);
    count += 1;
  };

  await go('overview#code=' + access.linkCode());
  await until(page, 'signing in', `!!document.querySelector('${button('the overview')}')`);
  plainSvg((await grab('the usage chart', 'SVG')).text, 'the chart of Overview');
  count += 1;
  await go('chat/t' + ids.first);
  for (const [format, as] of [['HTML', 'html'], ['JSON', 'json']]) {
    await press(page, '#tv-more');
    await choose(page, 'Export');
    await choose(page, format);
    sameFile((await saved('the thread')).text, readFileSync(join(out, 'thread.' + as), 'utf8'), 'the thread as ' + format);
    count += 1;
  }
  await go('group/crew');
  await exports('this group', 'HTML', 'group.html');
  await exports('this group', 'JSON', 'group.json');
  await go('session/ann');
  await exports('this session', 'HTML', 'session.html');
  await exports('this session', 'JSON', 'session.json');
  await go('search?q=zebra&sort=new');
  for (const as of ['html', 'json', 'csv']) await exports('the search', as.toUpperCase(), 'search.' + as);
  await go('usage');
  await until(page, 'all days', `(() => { const b = [...document.querySelectorAll('.seg2 button')].find((x) => x.textContent === 'All'); b?.click(); return !!b; })()`);
  await until(page, 'all days on screen', `[...document.querySelectorAll('.seg2 button')].some((x) => x.textContent === 'All' && x.getAttribute('aria-checked') === 'true')`);
  await exports('usage', 'JSON', 'usage.json');
  const theirs = (folder, part) => join(folder, readdirSync(join(out, folder)).find((n) => n.startsWith('murmur-' + part + '-2')));
  await exports('the murmur or SendMessage table', 'CSV', theirs('usage-csv', 'usage-murmur-or-sendmessage'));
  // The seeded bus has no full day counted, so the page has no chart of other ways and no button for it.
  const charts = ['the daily numbers', 'the chart of what was left out'];
  for (const what of charts) {
    const svg = await grab(what, 'SVG');
    plainSvg(svg.text, 'the button "' + what + '" as SVG');
    sameFile(svg.text, readFileSync(join(out, 'usage-svg', svg.name), 'utf8'), 'the button "' + what + '" as SVG against usage-svg/' + svg.name);
    twice((await grab(what, 'PNG')).bytes, svg.text, what);
    count += 1;
  }
  await go('overview');
  await until(page, 'the panels of Overview', `['Needs attention', 'Since you left', 'Groups'].every((t) =>
    document.querySelector('section.panel[aria-label="' + t + '"]')?.getClientRects().length)`);
  for (const [what, header] of [['the Needs attention list', 'What,From,Kind,Message,Thread,Since'],
    ['the Since you left list', 'Message,Thread,Time,From,Kind,First line']]) {
    const { text } = await grab(what, 'CSV');
    check(text.replace('\ufeff', '').startsWith(header + '\r\n'), what + ': the CSV begins with ' + text.slice(0, 80));
    count += 1;
  }
  // Only the page has this file: its widths are measured with those of the command.
  writeFileSync(join(out, 'overview.html'), (await grab('the overview', 'HTML')).bytes);
  // The command has the same table of all groups.
  await exports('the Groups list', 'CSV', theirs('groups-csv', 'groups-groups'));
  // Nobody wrote in the last hour: the tables are empty and the drawing is still there.
  await go('map?period=hour');
  await until(page, 'the empty map', `document.querySelector('.mp-note')?.textContent.includes('Nobody wrote')`);
  const empty = (await grab('the map', 'HTML')).text;
  check(empty.includes('<figure><svg') && empty.split('Nothing.').length === 3, 'the HTML of an empty map lacks the drawing or its two empty tables');
  await go('map?period=all');
  await until(page, 'the drawing', `!!document.querySelector('.mp-point')`);
  await exports('the map', 'CSV', theirs('map-csv', 'map-map-pairs'));
  const whole = (await grab('the map', 'HTML')).text;
  const order = ['<figure><svg', '>Map pairs</h2>', '>Map sessions</h2>'].map((s) => whole.indexOf(s));
  check(order.every((at, i) => at > (order[i - 1] ?? -1)) && whole.includes('<circle'), 'the HTML of the map: drawing and tables at ' + order);
  count += 2;
  const drawing = await grab('the map', 'SVG');
  const file = join(work, 'map.svg');
  writeFileSync(file, drawing.bytes);
  plainSvg(drawing.text, 'the map drawing');
  await run('python3', ['-I', '-c', 'import sys, xml.dom.minidom; xml.dom.minidom.parse(sys.argv[1])', file]);
  check(!/ class=| data-|<script/.test(drawing.text) && drawing.text.includes('<circle'), 'the map drawing holds page attributes, or no point');
  twice((await grab('the map', 'PNG')).bytes, drawing.text, 'the map');
  await go('sessions');
  // The page has its own order of sessions, the command the broker's: the same lines, sorted.
  await exports('the sessions', 'CSV', 'sessions.csv', true);

  // With the switch on: no folder, no session id, and what is left of a table of machines is nothing.
  await press(page, button('the sessions'));
  await choose(page, 'Leave out folders and session ids');
  check(await until(page, 'the switch', `${itemOf('Leave out folders and session ids')}?.getAttribute('aria-checked') === 'true'
    && document.activeElement === ${itemOf('Leave out folders and session ids')}`), 'the switch is not on');
  await choose(page, 'CSV');
  sameFile((await saved('sessions without paths')).text, readFileSync(join(out, 'nopaths-sessions.csv'), 'utf8'), 'sessions without paths', true);
  count += 1;
  await go('health');
  await press(page, button('the Machines list'));
  await choose(page, 'CSV');
  await toastSays(page, 'the refusal', 'this table holds only what the switch leaves out');
  await press(page, button('the Machines list'));
  await choose(page, 'Leave out folders and session ids');

  await checkPanels({ page, go, grab });

  // Everything, in one file.
  await go('settings');
  const all = JSON.parse((await grab('everything', 'JSON')).text);
  same(messagesOf(all), want.all, 'the button "everything"');
  // Each conversation and each table is the one the command writes into its folder.
  const written = filesIn(join(out, 'all')).filter((f) => f.endsWith('.json')).flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).parts);
  const lines = (parts) => parts.filter((p) => p.kind !== 'chart').map((p) => JSON.stringify(p)).sort().join('\n');
  sameFile(lines(all.parts), lines(written), 'the button "everything", part by part');
  await press(page, button('everything'));
  await choose(page, 'Leave out folders and session ids');
  // The menu stays open with the switch.
  await choose(page, 'JSON');
  const bare = (await saved('everything without paths')).text;
  for (const secret of SECRETS) check(!bare.includes(secret), 'everything with the switch on holds "' + secret + '"');
  await press(page, button('everything'));
  await choose(page, 'Leave out folders and session ids');
  count += 2;

  // Stopped in the middle: the first request for the thread is held back until the button is pressed again.
  await go('group/crew');
  let held;
  const hold = (m) => { if (m.method === 'Fetch.requestPaused') held = m.params.requestId; };
  devtools.listeners.add(hold);
  await page('Fetch.enable', { patterns: [{ urlPattern: '*api/thread?*' }] });
  await press(page, button('this group'));
  await choose(page, 'HTML');
  await until(page, 'the button turning into a stop button', `document.querySelector('${button('this group')}').getAttribute('aria-label') === 'Stop the export'`);
  for (let i = 0; i < 200 && !held; i++) await later(25);
  check(!!held, 'no request was held');
  await press(page, button('this group'));
  await toastSays(page, 'the stop', 'Export stopped, nothing was saved');
  await page('Fetch.disable');
  devtools.listeners.delete(hold);
  check(await until(page, 'the button back', `document.querySelector('${button('this group')}').getAttribute('aria-busy') === 'false'`), 'still busy');
  const offline = await page('Runtime.evaluate', { expression: `document.body.textContent.includes('Offline')`, returnByValue: true });
  check(!offline.result.value, 'a stopped export says the dashboard is offline');
  check(!readdirSync(down).some((n) => n.startsWith('murmur-')), 'a stopped or refused export left ' + readdirSync(down).join(', '));
  check(devtools.problems.length === 0, 'the dashboard: ' + devtools.problems.slice(0, 3).join(', '));
  await close();
  passed.push(count + ' files saved by the buttons of the dashboard are what the command writes; a stopped and a refused export save nothing');
}

try {
  // The whole run, so that the limit of chrome.mjs covers it.
  await withChrome('murmur-export-check-chrome-', async (devtools) => {
    const ids = await seed();
    await exportAll(ids);
    const want = expected(ids);
    checkJson(want);
    checkNames();
    checkNoPaths();
    await Promise.all([checkHtml(devtools, want), checkFiles()]);
    await checkCharts(devtools);
    await checkButtons(devtools, ids, want);
    await checkHeaders(devtools);
    // Last: from here on the command speaks as the session and no longer as the owner.
    await checkUnchanged(ids);
  });
} catch (e) {
  failures.push(e.stderr || e.stack || String(e));
} finally {
  for (const d of dashboards) await d.close();
  for (const c of clients) c.close();
  await broker?.stop();
  store?.close();
}
for (const line of passed) console.log('checked ' + line);
for (const line of failures) console.log('FAIL: ' + line);
console.log((failures.length ? failures.length + ' failures' : 'all passed') + ' in ' + ((Date.now() - started) / 1000).toFixed(1) + ' s');
process.exitCode = failures.length ? 1 : 0;
