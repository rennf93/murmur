// Every page of the dashboard in a real browser, on the demo's invented data: node scripts/ui-check.mjs
// A tooltip shows on hover, on Tab and after the page redraws, and no page logs an error.
// Needs a build (npm run build) and Chrome or Chromium, see scripts/chrome.mjs.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { quiet, root, withChrome } from './chrome.mjs';

const SIZE = { width: 1280, height: 900 };
// link, the file of pages/ that answers it, what shows that it is drawn. The addresses are ROUTES in src/dashboard.ts.
const PAGES = [
  ['overview', 'overview', '.att'],
  ['chat', 'chat', '#threadlist [role=option]'],
  ['chat/t180', 'chat', '.msg'],
  ['groups', 'groups', 'a[href$="group/team-api"]'],
  ['group/team-api', 'group', '.thread-row'],
  ['sessions', 'sessions', '.tbl tbody tr'],
  ['session/load-tester', 'session', '.att'],
  ['usage', 'usage', '.tbl tbody tr'],
  ['health', 'health', '.mach'],
  ['settings', 'settings', '.set-row'],
  ['search?q=limit', 'search', '.sr-hit'],
  ['map', 'map', '.mp-svg .mp-name'],
  ['map/@team-api', 'map', '.mp-svg .mp-name'],
  ['no-such-page', 'missing', '#rail a'],
];
// The header's button is on every page; a page may have a control of its own as well.
const CONTROLS = [['of the page', '.main > main :is([data-tip], .icon-btn[aria-label])'], ['in the header', '#theme-btn']];

const failed = [];
for (const file of readdirSync(join(root, 'dashboard/pages'))) {
  const name = /^(.*)\.html$/.exec(file)?.[1];
  if (name && !PAGES.some(([, page]) => page === name)) {
    failed.push(`dashboard/pages/${file} has no address in this script`);
  }
}

async function check({ newPage, listeners }, [link, file, ready]) {
  const lines = [];
  const errors = [];
  const { sessionId, page, goto, close } = await newPage({ newWindow: true });
  const listen = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    // The page for a wrong address is itself answered with 404.
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !(file === 'missing' && m.params.entry.url?.endsWith(`/${link}`))) {
      errors.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    }
  };
  listeners.add(listen);
  const run = async (expression) => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const until = (test, ms) => run(`(async () => {
    for (const end = Date.now() + ${ms}; ; await new Promise((done) => setTimeout(done, 25))) {
      const got = (${test})();
      if (got || Date.now() > end) return got || null;
    }
  })()`);
  const frames = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))';
  const mouse = (x, y) => page('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const key = async (name, code, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers });
    }
  };
  // The first control that can be reached by pointer and by Tab. It is kept as window.__control.
  const pick = (selector) => run(`(async () => {
    for (const n of document.querySelectorAll(${JSON.stringify(selector)})) {
      if (n.disabled || n.tabIndex < 0 || !n.getClientRects().length) continue;
      n.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      await ${frames};
      const r = n.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (!n.contains(document.elementFromPoint(x, y))) continue;
      window.__control = n;
      return { x, y, name: (n.getAttribute('aria-label') || n.dataset.tip || n.textContent).slice(0, 40) };
    }
    return null;
  })()`);
  const tip = async () => {
    const got = await until(`() => {
      const t = document.getElementById('tip');
      if (!t || t.hidden || !t.textContent) return null;
      const r = t.getBoundingClientRect();
      return { inside: r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
    }`, 1000);
    return !got ? 'no tooltip' : got.inside ? '' : 'tooltip outside the window';
  };
  const away = async () => {
    await mouse(1, 1);
    await run('document.activeElement?.blur()');
  };
  const hover = async (at) => {
    await away();
    await mouse(at.x, at.y);
    return tip();
  };
  const tab = async () => {
    await away();
    await run(frames);
    for (let i = 0; i < 400; i++) {
      await key('Tab', 9);
      if (await run('document.activeElement === window.__control')) return tip();
    }
    return 'Tab never got there';
  };
  const redraw = () => run(`(async () => {
    const { redraw } = await import('/state.js');
    for (const part of ['page', 'people', 'list', 'health']) redraw(part);
    await new Promise((done) => setTimeout(done, 200));
  })()`);
  const say = (what, wrong) => {
    lines.push(`  ${wrong ? 'FAIL' : 'ok  '} ${what}${wrong ? `: ${wrong}` : ''}`);
    if (wrong) failed.push(`${link}: ${what}: ${wrong}`);
  };

  try {
    await page('Log.enable');
    await page('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 1, mobile: false });
    await page('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page('Page.addScriptToEvaluateOnNewDocument', { source: quiet });
    await goto(link);
    if (!await until(`() => document.querySelector(${JSON.stringify(ready)})`, 5000)) say('is drawn', `no ${ready}`);
    await run('document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 300)))');
    for (const [where, selector] of CONTROLS) {
      let at = await pick(selector);
      if (!at) {
        lines.push(`  -    no control ${where} has a tooltip`);
        continue;
      }
      const what = `control ${where} "${at.name}"`;
      say(`${what}, pointer`, await hover(at));
      say(`${what}, Tab`, await tab());
      await redraw();
      at = await pick(selector);
      say(`${what}, pointer after a redraw`, at ? await hover(at) : 'the control is gone');
    }
    say('no console error', [...new Set(errors)].join('; '));
  } catch (e) {
    say('could be checked', e.message);
  } finally {
    listeners.delete(listen);
    await close();
  }
  return `${link}\n${lines.join('\n')}`;
}

const started = Date.now();
await withChrome('murmur-ui-check-', async (bus) => {
  const done = [];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < PAGES.length) {
      const i = next++;
      done[i] = await check(bus, PAGES[i]);
    }
  }));
  console.log(done.join('\n'));
});
console.log(`${String(PAGES.length)} pages in ${((Date.now() - started) / 1000).toFixed(1)} s`);
if (failed.length) {
  console.error(`${String(failed.length)} failed:\n${failed.join('\n')}`);
  process.exitCode = 1;
}
