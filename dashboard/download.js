/* The download button and its menu: what a page shows, saved as a file that is made here. Nothing is sent anywhere. One export
   runs at a time; its state lives here, since a repaint builds the buttons anew. The export modules load when one is asked for. */
import { h, icon } from './dom.js';
import { api } from './api.js';
import { prefs, setNoPaths } from './prefs.js';
import { openMenu, toast } from './windows.js';

export const PAGE = ['html', 'json'];
export const TABLE = ['csv', 'json'];
export const ALL = ['html', 'csv', 'json'];
const FORMATS = { html: ['HTML', 'One file, opens without a network', 'text/html'], json: ['JSON', 'For a program to read', 'application/json'],
  csv: ['CSV', 'A table for a spreadsheet', 'text/csv'] };
const listed = (words) => words.slice(0, -1).join(', ') + ' or ' + words.at(-1);
const WAIT_SAYS = 800; // from then on a notice says what is read
let running = null; // { key, title, stop }

const keyOf = (what) => 'dl:' + what;
const stopIt = () => running?.stop.abort();
const size = (n) => (n < 1000 ? n + ' B' : n < 1e6 ? Math.round(n / 1000) + ' KB' : (n / 1e6).toFixed(1) + ' MB');

/** The button of `what`, such as "the map". formats: PAGE, TABLE or all three. read(reader, ctx) gives { name, title, parts }
    with export-read.js as reader. title: what a notice calls it, or what makes that, where `what` does not name it. */
export function downloadBtn(what, formats, read, title) {
  const key = keyOf(what);
  const button = h('button', { type: 'button', class: 'icon-btn sm dl', 'data-k': key, 'aria-expanded': 'false',
    onclick: () => (running?.key === key ? stopIt() : exportMenu(button, what, formats, read, title)) });
  button.paint = () => {
    const busy = running?.key === key;
    button.setAttribute('aria-label', busy ? 'Stop the export' : 'Export ' + what);
    button.setAttribute('aria-busy', String(busy));
    if (busy) button.removeAttribute('aria-haspopup'); else button.setAttribute('aria-haspopup', 'menu');
    button.dataset.tip = busy ? 'Stop the export, nothing is saved' : 'Save it as ' + listed(formats.map((as) => FORMATS[as][0]));
    button.replaceChildren(icon(busy ? 'x' : 'download', 's'));
  };
  button.paint();
  return button;
}

/** The item of a menu that exports `what`; anchor() is the control the format menu opens at. */
export const exportItem = (what, anchor, formats, read, title) => (running?.key === keyOf(what)
  ? { label: 'Stop the export', icon: 'x', run: stopIt }
  : { label: 'Export', icon: 'download', run: () => exportMenu(anchor(), what, formats, read, title) });

export function exportMenu(anchor, what, formats, read, title = what) {
  if (running) {
    toast('Still exporting ' + running.title, 'info', { label: 'Stop', run: stopIt });
    return;
  }
  const flip = () => {
    setNoPaths(!prefs.noPaths);
    // A page may have painted the button again meanwhile: closing the menu put the focus on the new one.
    exportMenu(anchor.isConnected === false ? document.activeElement : anchor, what, formats, read, title);
    document.querySelector('.menu:not(.out) [role="menuitemcheckbox"]')?.focus();
  };
  openMenu(anchor, [
    ...formats.map((as) => ({ label: FORMATS[as][0], sub: FORMATS[as][1],
      run: () => save(keyOf(what), typeof title === 'function' ? title() : title, as, read) })),
    { sep: true },
    { label: 'Leave out folders and session ids', sub: 'The text of messages stays as it is', many: true, checked: prefs.noPaths, run: flip },
  ], { label: 'Export ' + what, align: 'end' });
  // With the switch on it would take the focus, which the first format is to have.
  document.querySelector('.menu:not(.out) [role="menuitem"]')?.focus();
}

const repaint = () => { for (const button of document.querySelectorAll('.dl')) button.paint(); };

/** Reads what `read` asks for and writes the one file of it: { name, text }. */
async function make(as, read, signal) {
  const [files, page, reader, from] = await Promise.all([import('./export-files.js'), import('./export-html.js'),
    import('./export-read.js'), import('./export-source.js')]);
  const madeAt = Date.now();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const get = (path) => api(path, { signal });
  const { version } = await get('/api/settings');
  const found = await read(reader, { source: from.apiSource(get), noPaths: prefs.noPaths });
  const report = { title: found.title, madeAt, zone, version, parts: found.parts };
  const text = as === 'csv' ? files.toCsv(found.parts.find((p) => p.kind === 'sheet'), zone)
    : as === 'json' ? files.toJson(report) : page.toHtml(report);
  return { name: files.fileName(found.name, as, madeAt, zone), text };
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  // Much later: a busy computer reads the address long after the click. Leaving the page frees it too.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const ask = (e) => e.preventDefault();

async function save(key, title, as, read) {
  const stop = new AbortController();
  running = { key, title, stop };
  repaint();
  // Leaving the page would stop it without a word.
  window.addEventListener('beforeunload', ask);
  const slow = setTimeout(() => toast('Reading ' + title, 'info', { label: 'Stop', run: stopIt }), WAIT_SAYS);
  try {
    const { name, text } = await make(as, read, stop.signal);
    stop.signal.throwIfAborted();
    const blob = new Blob([text], { type: FORMATS[as][2] });
    download(name, blob);
    toast(name + ', ' + size(blob.size));
  } catch (e) {
    if (stop.signal.aborted) toast('Export stopped, nothing was saved', 'info');
    // The export's own refusals and the server's have a code and say what happened; anything else is a fault.
    else toast((typeof e.code === 'string' ? '' : 'The export failed: ') + e.message, 'err');
  } finally {
    clearTimeout(slow);
    window.removeEventListener('beforeunload', ask);
    running = null;
    repaint();
  }
}
