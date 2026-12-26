/* The window that shows the handoff page of a session, a thread or a group. The page is text from outside: it is only ever textContent. */
import { h } from './dom.js';
import { api } from './api.js';
import { download, size } from './download.js';
import { fileName } from './export-files.js';
import { companyOf, fmtN } from './format.js';
import { withSummary } from './handoff-text.js';
import { win } from './new-group.js';
import { muted } from './rows.js';
import { copyBtn, copyText, toast } from './windows.js';

const about = ({ session, thread, group }) => (session ? { title: session, command: session, name: session }
  : thread ? { title: 'thread t' + thread, command: 'thread ' + thread, name: 't' + thread }
    : { title: '@' + group, command: 'group ' + group, name: group });

const button = (cls, text, tip, onclick) => h('button', { type: 'button', class: 'btn ' + cls, text, tip, onclick });

/* The button that adds a summary, into the foot, and who gets the page. first: the page as it came. */
function summary({ first, cost, view, signal, show, extra, foot }) {
  const company = companyOf(view);
  const said = h('p', { class: 'muted', role: 'status' });
  let label = 'Add a summary';
  let busy = false;
  const words = () => label + ' (about ' + fmtN(cost) + ' tokens)';
  const ask = button('btn-outline', words(), company ? 'Goes to ' + company : 'Read on your network: nothing leaves it', async () => {
    if (busy) return;
    busy = true;
    ask.textContent = 'Asking...';
    said.textContent = '';
    try {
      const got = await api('/api/handoff/summary', { method: 'POST', body: { page: first }, signal });
      if (got.ok) { show(withSummary(first, got.summary)); label = 'Ask again'; }
      else said.textContent = 'It did not work: ' + got.reason + '.';
    } catch (e) { said.textContent = e.message; }
    busy = false;
    ask.textContent = words();
  });
  foot.append(ask);
  extra.replaceChildren(muted(company ? 'A summary sends this page to ' + company + '.' : 'A summary is read on your network: nothing leaves it.'), said);
}

/** of: { session }, { thread } or { group }. */
export function openHandoff(of) {
  const { title, command, name } = about(of);
  const stop = new AbortController();
  let shown = '';
  const status = h('p', { class: 'muted', role: 'status' });
  const retry = button('btn-outline btn-s', 'Try again', 'Ask for the page once more', () => get());
  const page = h('pre', { class: 'ho-page', tabindex: '0', role: 'region', 'aria-label': 'The handoff page', hidden: true });
  const extra = h('div', { class: 'ho-summary' });
  const copy = button('btn-primary', 'Copy', 'Copy the page shown', () => copyText(shown, 'the page'));
  const save = button('btn-outline', 'Save', 'Save the page shown as a file', () => {
    const file = fileName(name, 'md', Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone);
    const blob = new Blob([shown], { type: 'text/markdown' });
    download(file, blob);
    toast(file + ', ' + size(blob.size));
  });
  const foot = h('div', { class: 'win-foot' }, copy, save);
  const show = (text) => { shown = text; page.textContent = text; };
  // The heading stands in an element of its own, so that the page and the window can scroll to it. The focus stays.
  const showSummary = (text) => {
    shown = text;
    const at = text.indexOf('\n## Summary\n') + 1;
    const heading = h('span', { text: '## Summary' });
    page.replaceChildren(text.slice(0, at), heading, text.slice(at + heading.textContent.length));
    heading.scrollIntoView({ block: 'start' });
  };

  async function get() {
    retry.hidden = true;
    status.textContent = 'Writing the page, this can take a few seconds';
    copy.disabled = save.disabled = true;
    try {
      const got = await api('/api/handoff?' + new URLSearchParams(of), { signal: stop.signal });
      // Who would read it; without that word the button is not offered.
      const view = got.cost === undefined ? null : await api('/api/assistant', { signal: stop.signal }).catch(() => null);
      // Empty, it would still take its gap.
      status.hidden = true;
      page.hidden = false;
      copy.disabled = save.disabled = false;
      show(got.page);
      if (view) summary({ first: got.page, cost: got.cost, view, signal: stop.signal, show: showSummary, extra, foot });
    } catch (e) {
      status.textContent = e.message;
      retry.hidden = false;
    }
  }

  win('Handoff of ' + title, [
    status, retry,
    muted('Give this page to a new session, and it goes on from here.'),
    muted('Or type this there:'),
    h('div', { class: 'ho-command' }, h('code', { text: 'murmur handoff ' + command }), copyBtn('the command', 'murmur handoff ' + command)),
    page, extra,
    muted('What looks like a key is hidden, a password in a sentence is not. Read it before you pass it on.'),
    foot,
  ], null, () => stop.abort());
  get();
}
