/* What stands above a thread's messages and under its title: purpose and note, the earlier private threads, what was carried over. */
import { thread } from './links.js';
import { h, icon } from './dom.js';
import { redraw } from './state.js';
import { plural } from './format.js';
import { api } from './api.js';
import { threadUpdate } from './store.js';
import { closeWin, win } from './new-group.js';

const PURPOSE = 160;
const NOTE = 500;

/** Both fields in one window: saving an empty one clears it. */
export function editAbout(t) {
  const purpose = h('input', { id: 'ab-purpose', type: 'text', maxlength: String(PURPOSE), autocomplete: 'off', value: t.purpose || '' });
  const note = h('textarea', { id: 'ab-note', maxlength: String(NOTE), rows: '5' });
  note.value = t.note || '';
  const err = h('p', { class: 'err', role: 'alert' });
  const save = async (patch) => {
    try {
      await threadUpdate(t.id, patch, { quiet: true });
      closeWin();
      redraw('thread-head');
    } catch (e) { err.textContent = e.message; }
  };
  const form = h('form', { class: 'about-form', onsubmit: (e) => {
    e.preventDefault();
    save({ purpose: purpose.value.trim() || null, note: note.value.trim() || null });
  } },
    h('div', { class: 'field' }, h('label', { for: 'ab-purpose', text: 'Purpose' }), purpose),
    h('div', { class: 'field' }, h('label', { for: 'ab-note', text: 'Note' }), note), err,
    h('div', { class: 'about-acts' },
      t.note ? h('button', { type: 'button', class: 'btn btn-ghost', text: 'Remove note', onclick: () => save({ note: null }) }) : null,
      h('button', { type: 'submit', class: 'btn btn-primary', text: 'Save' })));
  win('Purpose and note', [form], purpose);
}
/** Under the title; a thread with neither shows nothing. */
export function aboutLines(t) {
  return [
    t.purpose ? h('p', { class: 'tv-sub tv-purpose', tip: 'What this thread is for: ' + t.purpose, tabindex: '0', text: t.purpose }) : null,
    t.note ? h('div', { class: 'slip' }, h('p', { tabindex: '0', text: t.note }),
      h('button', { type: 'button', class: 'btn btn-ghost btn-s', id: 'tv-note-edit', 'aria-label': 'Edit the purpose and note',
        tip: 'Change what the thread is for, or your note',
        onclick: () => editAbout(t) }, icon('pencil', 's'), 'Edit')) : null,
  ];
}

/** The owner's threads with this session from before it had a channel. */
function earlier(t) {
  if (!t.earlier || !t.earlier.length) return null;
  return h('details', { class: 'earlier-threads' }, h('summary', { text: 'Earlier private threads (' + t.earlier.length + ')' }),
    h('ul', null, t.earlier.map((e) => h('li', null, h('a', { href: thread(e.threadId) }, h('span', { text: e.first || 'Thread t' + e.threadId }),
      h('small', { text: plural(e.messages, 'message', 'messages') }))))));
}
/** Which part the thread goes on from, counted back along the chain. */
async function partOf(id) {
  let n = 1;
  for (let at = id; at; n += 1) at = (await api('/api/thread?threadId=' + at + '&around=0&radius=0')).continues;
  return n - 1;
}
/** murmur's own words for a part that goes on from a full thread: a block, not a message. */
function carried(t) {
  if (!t.handoff) return null;
  const title = h('b', { text: 'Carried over from the part before' });
  if (t.continues) partOf(t.continues).then((n) => { title.textContent = 'Carried over from part ' + n; }, () => {});
  const text = h('p', { class: 'carried-text', id: 'carried-text', text: t.handoff });
  const all = h('button', { type: 'button', class: 'toggle-more', tip: 'Show or hide the rest of it', 'aria-expanded': 'false',
    'aria-controls': 'carried-text', text: 'Show all', onclick: () => {
    const open = text.classList.toggle('open');
    all.setAttribute('aria-expanded', String(open));
    all.textContent = open ? 'Show less' : 'Show all';
  } });
  return h('section', { class: 'carried', 'aria-label': 'Carried over' }, h('div', { class: 'carried-head' }, title,
    t.continues ? h('a', { href: thread(t.continues), text: 'Open that part' }) : null), text, all);
}
export const topBlocks = (t) => [earlier(t), carried(t)].filter(Boolean);
