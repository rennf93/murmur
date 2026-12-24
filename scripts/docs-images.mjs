// The pictures in docs/dashboard.md, README.md and the demo page, taken from the real page on invented data: node scripts/docs-images.mjs
// Needs a build (npm run build) and Chrome or Chromium; CHROME names the binary when it is not in a usual place.

const DESKTOP = [1440, 900];
const PHONE = [390, 844];
// Heights that end a page between two rows, not through one.
const OVERVIEW = [1440, 1296];
const GROUP = [1440, 930];
const SESSION = [1440, 900];
const PREVIEW = [1280, 800];
const CONVERSATION = `click('#seg-all'); click(await find('#threadlist [role=option]', 'Errors are problem+json from now on')); await find('.msg');`;
// The thread stays open beside the list of what waits.
const BESIDE_WAITING = `${CONVERSATION} click('#seg-waiting'); await find('#seg-waiting[aria-current="page"]');`;

// name, link, size, what to do before the picture (runs in the page: find, click, type)
const PICTURES = [
  ['chat', 'chat', DESKTOP, BESIDE_WAITING],
  ['new-message', 'chat', DESKTOP, `${BESIDE_WAITING}
    click('#new-btn');
    for (const who of ['@team-api', 'docs-writer']) { type('.compose .picker input', who); key('.compose .picker input', 'Enter'); }
    type('.compose textarea', 'Freeze the API on Friday\\n\\nLast call for changes to the limits headers. Reply here if you still need one.');`],
  ['reply', 'chat', DESKTOP, `click(await find('#threadlist [role=option]', 'Which retry limit should we ship?'));
    click(await find('[aria-label^="Answer m"]'));
    type('.dock-ta', 'Five. A slow restart of the database is the case that matters.');`],
  ['settings-access', 'settings', DESKTOP, `await find('.set-row', 'Add a device');`],
  ['group-members', 'group/team-api/members', DESKTOP, `await find('.tbl tbody tr', 'reviewer');`],
  ['group-decisions', 'group/team-api/decisions', DESKTOP, `await find('.att', 'Rate limit');`],
  ['sessions', 'sessions', DESKTOP, `await find('.tbl tbody tr', 'api-lead');`],
  ['map', 'map', DESKTOP, `await find('.mp-svg .mp-name', 'api-lead'); await find('.mp-side .mp-row');`],
  ['search', 'search?q=limit', DESKTOP, `await find('.sr-hit mark', 'limit'); await find('.sr-side-a');`],
  ['session', 'session/load-tester', SESSION, `await find('h1', 'load-tester'); await find('.att');`],
  ['phone-chat', 'chat', PHONE, CONVERSATION],
  ['overview', 'overview', OVERVIEW, `await find('.att', 'Which retry limit'); await find('.talk-r');`],
  ['phone-overview', 'overview', [390, 792], `await find('.att', 'Which retry limit');`],
  ['usage', 'usage', DESKTOP, `await find('.tbl tbody tr', 'api-lead');`],
  ['health', 'health', DESKTOP, `await find('.att', 'load-tester'); await find('.mach', 'studio');`],
  ['group-threads', 'group/team-api', GROUP, `await find('.thread-row', 'Pagination'); await find('h2', 'Asked from other groups');`],
  ['new-thread', 'group/team-api', GROUP, `click(await find('.ph-btns button', 'New thread'));
    type('.compose .field.topic input', 'Export format');
    type('.compose textarea', 'CSV or JSON for the order exports? Say which one your clients read.');`],
  ['tags', 'chat', DESKTOP, `${BESIDE_WAITING}
    const box = await find('.dock-ta'); box.focus(); box.value = 'Can you check this, @'; box.setSelectionRange(box.value.length, box.value.length);
    box.dispatchEvent(new Event('input', { bubbles: true })); await find('.tag-list [role=option]');`],
  // The picture on the demo's page, in docs/demo/ as PNG.
  ['preview', 'overview', PREVIEW, `await find('.att', 'Which retry limit'); await find('.talk-r');`],
];

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'docs/assets/dashboard');
const MAX_BYTES = 150_000;

const chrome = process.env.CHROME || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((p) => existsSync(p));
if (!chrome) {
  throw new Error('No Chrome found. Name the binary in CHROME.');
}

// The real dashboard serves the pages; the demo's invented bus goes in front of each and answers for its API.
const { startDashboard } = await import('../dist/dashboard.js');
const dashboard = await startDashboard({ request: async () => ({}) }, { port: 0, access: {}, busToken: '' });
const server = createServer(async (req, res) => {
  if (req.url === '/fake.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(join(root, 'docs/demo/fake.js')));
    return;
  }
  const answer = await fetch(`http://127.0.0.1:${String(dashboard.port)}${req.url}`);
  const type = answer.headers.get('content-type');
  let body = Buffer.from(await answer.arrayBuffer());
  if (type.startsWith('text/html')) {
    body = body.toString().replace('<head>', '<head><script src="/fake.js"></script>');
  }
  res.writeHead(answer.status, { 'content-type': type }).end(body);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${String(server.address().port)}/`;

const profile = mkdtempSync(join(tmpdir(), 'murmur-pictures-'));
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--lang=en-US', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const exited = new Promise((done) => browser.once('exit', done));
const stop = () => browser.kill();
process.once('SIGINT', () => { stop(); process.exit(130); });
const deadline = setTimeout(() => { console.error('Gave up after 60 s.'); stop(); process.exit(1); }, 60_000);

// Runs in the page. quiet: the demo's news (every 7 s) would change a picture on a slow machine.
const quiet = 'const every = window.setInterval; window.setInterval = (f, ms, ...a) => (ms === 7000 ? 0 : every(f, ms, ...a));';
const helpers = `
  const node = (x) => (typeof x === 'string' ? document.querySelector(x) : x);
  const find = async (sel, text = '') => {
    for (let i = 0; i < 200; i++) {
      const n = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(text));
      if (n) return n;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error('not on the page: ' + sel + ' ' + text);
  };
  const click = (x) => node(x).click();
  const type = (x, value) => { const n = node(x); n.focus(); n.value = value; n.dispatchEvent(new Event('input', { bubbles: true })); };
  const key = (x, k) => node(x).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
`;
const settle = `
  if (!document.querySelector('.tag-list:not([hidden])')) document.activeElement?.blur();
  const scroll = document.querySelector('.tv-scroll');
  if (scroll) scroll.scrollTop = scroll.scrollHeight;
  await document.fonts.ready;
  await new Promise((done) => setTimeout(done, 700));
  for (const t of document.querySelectorAll('.toast, .tip')) t.remove();
`;

try {
  const url = await new Promise((done, fail) => {
    let text = '';
    browser.stderr.on('data', (d) => {
      text += String(d);
      const m = /DevTools listening on (ws:\S+)/.exec(text);
      if (m) {
        done(m[1]);
      }
    });
    exited.then(() => fail(new Error(`Chrome did not start: ${text}`)));
  });
  const ws = new WebSocket(url);
  await new Promise((done, fail) => { ws.onopen = done; ws.onerror = () => fail(new Error('No DevTools connection')); });
  const waiting = new Map();
  const listeners = new Set();
  const problems = [];
  let next = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const [done, fail] = waiting.get(m.id);
      if (m.error) {
        fail(new Error(m.error.message));
      } else {
        done(m.result);
      }
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') {
      problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    }
    for (const l of listeners) {
      l(m);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
    waiting.set(++next, [done, fail]);
    ws.send(JSON.stringify({ id: next, method, params, sessionId }));
  });

  for (const [name, link, [width, height], before] of PICTURES) {
    for (const theme of ['light', 'dark']) {
      // A target each: no storage, scroll position or draft carries from one picture to the next.
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const page = (method, params) => send(method, params, sessionId);
      const phone = width < 768;
      await page('Page.enable');
      await page('Runtime.enable');
      const preview = name === 'preview';
      await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: preview ? 1 : 2, mobile: phone });
      await page('Emulation.setTouchEmulationEnabled', { enabled: phone });
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: quiet });
      const loaded = new Promise((done) => {
        const l = (m) => {
          if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') {
            listeners.delete(l);
            done();
          }
        };
        listeners.add(l);
      });
      await page('Page.navigate', { url: base + link });
      await loaded;
      const { exceptionDetails } = await page('Runtime.evaluate', { expression: `(async () => { ${helpers} await find('#rail a'); ${before} ${settle} })()`, awaitPromise: true });
      if (exceptionDetails) {
        throw new Error(`${name}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      }
      let picture;
      for (let quality = 86; !picture || (!preview && picture.length > MAX_BYTES); quality -= 8) {
        if (quality < 30) {
          throw new Error(`${name}-${theme} does not fit in ${String(MAX_BYTES)} bytes`);
        }
        picture = Buffer.from((await page('Page.captureScreenshot', preview ? { format: 'png' } : { format: 'webp', quality })).data, 'base64');
      }
      const file = `${name}-${theme}.${preview ? 'png' : 'webp'}`;
      writeFileSync(join(preview ? join(root, 'docs/demo') : out, file), picture);
      console.log(`${file} ${String(picture.length)}`);
      await send('Target.closeTarget', { targetId });
    }
  }
  if (problems.length) {
    throw new Error(`The page reported errors:\n${[...new Set(problems)].join('\n')}`);
  }
  ws.close();
} finally {
  clearTimeout(deadline);
  stop();
  await exited;
  server.closeAllConnections();
  server.close();
  await dashboard.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
