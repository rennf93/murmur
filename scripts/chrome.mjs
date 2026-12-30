// What the scripts that drive the dashboard in a browser share: the demo's server, headless Chrome and its DevTools
// connection. Needs a build (npm run build) and Chrome or Chromium; CHROME names the binary when it is not in a usual place.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));

// Runs in the page. quiet: the demo's news (every 7 s) would change a picture on a slow machine.
export const quiet = 'const every = window.setInterval; window.setInterval = (f, ms, ...a) => (ms === 7000 ? 0 : every(f, ms, ...a));';

/** Starts both, runs `use`, and takes both down again, however it ends. Gives up `patience` seconds after the last page closed, or after 300. */
export async function withChrome(prefix, use, patience = 120) {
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
  const profile = mkdtempSync(join(tmpdir(), prefix));
  // Its rail has Entire where the command is: a stand-in, so that it does not depend on this computer.
  writeFileSync(join(profile, 'entire'), '', { mode: 0o755 });
  const dashboard = await startDashboard({ request: async () => ({}) }, { port: 0, access: {}, busToken: '', entire: { env: { PATH: profile }, dirs: [] } });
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

  // NativeNotifications off: a headless Chrome's notifications go to the Mac's own Notification Center.
  // Timers of a hidden tab get 1% of the processor: on a busy computer its inbox came a minute late, and with it the notification.
  const browser = spawn(chrome, ['--headless=new', '--disable-features=NativeNotifications', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--disable-background-timer-throttling', '--lang=en-US', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise((done) => browser.once('exit', done));
  const stop = () => browser.kill();
  process.once('SIGINT', () => { stop(); process.exit(130); });
  const giveUp = (why) => { console.error(`Gave up: ${why}.`); stop(); process.exit(1); };
  const silence = setTimeout(giveUp, patience * 1000, `no page finished for ${String(patience)} s`);
  const deadline = setTimeout(giveUp, 300_000, 'not done after 300 s');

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
    // A target each: no storage, scroll position or draft carries from one page to the next.
    const newPage = async (options = {}) => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', ...options });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const page = (method, params) => send(method, params, sessionId);
      await page('Page.enable');
      await page('Runtime.enable');
      // null: the same page again, as the reload button does.
      const goto = async (link) => {
        const loaded = new Promise((done) => {
          const l = (m) => {
            if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') {
              listeners.delete(l);
              done();
            }
          };
          listeners.add(l);
        });
        await (link === null ? page('Page.reload') : page('Page.navigate', { url: base + link }));
        await loaded;
      };
      return { sessionId, page, goto, close: () => { silence.refresh(); return send('Target.closeTarget', { targetId }); } };
    };
    await use({ newPage, listeners, problems, send });
    ws.close();
  } finally {
    clearTimeout(silence);
    clearTimeout(deadline);
    stop();
    await exited;
    // Chrome's crash helper can outlive it and hold this open, and then the script never ends.
    browser.stderr.destroy();
    server.closeAllConnections();
    server.close();
    await dashboard.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
