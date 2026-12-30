// The pictures in docs/dashboard.md, README.md and the demo page, taken from the real page on invented data: node scripts/docs-images.mjs
// Needs a build (npm run build) and Chrome or Chromium, see scripts/chrome.mjs.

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
    await find('#tv-conv .dock-ta');
    type('#tv-conv .dock-ta', 'Five. A slow restart of the database is the case that matters.');`],
  ['settings-access', 'settings', DESKTOP, `await find('.set-row', 'Add a device');`],
  ['group-members', 'group/team-api/members', DESKTOP, `await find('.tbl tbody tr', 'reviewer');`],
  ['group-decisions', 'group/team-api/decisions', DESKTOP, `await find('.att', 'Rate limit');`],
  ['sessions', 'sessions', DESKTOP, `await find('.tbl tbody tr', 'api-lead');`],
  ['tree', 'map/@team-api?period=week', DESKTOP, `click((await find('.tr-thread', 'Errors are problem+json')).closest('.tr-node').querySelector('.tr-tw')); await find('.tr-conv');`],
  ['map', 'map?view=map', DESKTOP, `await find('.mp-svg .mp-name', 'api-lead'); await find('.mp-side .mp-row');`],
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
  ['entire-reviews', 'entire/review/ada/harbor/83', [1440, 1040], `await find('.en-review button', 'Approve'); await find('.en-part', 'Findings');`],
  ['entire-memories', 'entire/memories?q=the&all=1', [1440, 1090], `click(await find('.en-mem[data-id$="000001"] .en-mem-text'));
    await find('.en-mem[data-id$="000001"] .en-links a'); await find('.en-mem[data-id$="000001"] .en-acts');`],
  ['entire-agents', 'entire/agents', [1440, 880], `await find('.en-agents .tbl tbody tr', 'docs-site'); await find('.en-agents .en-ses');`],
  ['phone-entire', 'entire/review/ada/harbor/83', PHONE, `await find('.en-review button', 'Approve');`],
  // The picture on the demo's page, in docs/demo/ as PNG.
  ['preview', 'overview', PREVIEW, `await find('.att', 'Which retry limit'); await find('.talk-r');`],
];

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { quiet, root, withChrome } from './chrome.mjs';

const out = join(root, 'docs/assets/dashboard');
const MAX_BYTES = 150_000;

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

await withChrome('murmur-pictures-', async ({ newPage, problems }) => {
  for (const [name, link, [width, height], before] of PICTURES) {
    for (const theme of ['light', 'dark']) {
      const { page, goto, close } = await newPage();
      const phone = width < 768;
      const preview = name === 'preview';
      await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: preview ? 1 : 2, mobile: phone });
      await page('Emulation.setTouchEmulationEnabled', { enabled: phone });
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: quiet });
      await goto(link);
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
      await close();
    }
  }
  if (problems.length) {
    throw new Error(`The page reported errors:\n${[...new Set(problems)].join('\n')}`);
  }
});
