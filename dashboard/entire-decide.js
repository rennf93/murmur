/* The buttons of a review and of its findings, and their windows. One press is one request, never a second try. What is sent
   as seen is the answer that was on screen when the button was pressed. */
import { el, h } from './dom.js';
import { api } from './api.js';
import { nameOf } from './format.js';
import { closeLayer, confirmDialog, once, toast } from './windows.js';
import { UNSURE, buttonsOf, madeBy, mergeLabel, resultSays, seenOf, whyNone } from './entire-decisions.js';
import { entireUrl, keyOf, nameOfReview, troubleSays } from './entire-reviews.js';

// By review: from a press until an answer newer than what was on screen then. `at`: of that answer, on the server's clock.
const pending = new Map();
const said = new Map();
const why = new Map();
// What is typed for a changes request, by review, until it is sent.
const drafts = new Map();
let openField = null;
let opened = 0;
let page = null;

/** `shown(key)`: the answer on screen. `again(review)`: asks for it anew. `paint`: redraws. */
export const wire = (hooks) => { page = hooks; };

/** What happened stays until the next press or until another review is opened. */
export function leave() {
  said.clear();
  openField = null;
  closeLayer(el.confirmLayer);
}

/** What the redraw depends on. */
export const decideSig = (key) => [isOff(key), said.get(key), openField];

function isOff(key) {
  const press = pending.get(key);
  if (!press) return false;
  const now = page.shown(key);
  if (press.answered && now && !now.asking && now.at > press.at) pending.delete(key);
  return pending.has(key);
}

async function send(v, what, more, seen) {
  const key = keyOf(v);
  if (pending.has(key)) return;
  const press = { at: page.shown(key)?.at ?? 0, answered: false };
  pending.set(key, press);
  said.delete(key);
  page.paint();
  try {
    const done = await api('/api/entire/act', { method: 'POST', body: { do: what, owner: v.owner, repo: v.repo, number: v.number, ...more, seen } });
    press.at = done.at;
    if (done.ok) drafts.delete(key);
    said.set(key, resultSays(what, v, done, (d) => troubleSays(d, '').text, nameOf));
  } catch (e) {
    // Refused by murmur itself: nothing was sent.
    if (e.status >= 400 && e.status < 500) {
      pending.delete(key);
      toast(e.message, 'err');
      page.paint();
      return;
    }
    press.at = page.shown(key)?.at ?? press.at;
    said.set(key, UNSURE);
  }
  press.answered = true;
  page.paint();
  // The button that had the focus is off now.
  if (document.activeElement === document.body) document.querySelector('.en-said')?.focus();
  page.again({ owner: v.owner, repo: v.repo, number: v.number });
}

const line = (text) => h('p', { text });
const WINDOW = {
  approve: () => ({ title: 'Approve?', confirmLabel: 'Approve' }),
  withdraw: () => ({ title: 'Withdraw your approval?', confirmLabel: 'Withdraw approval' }),
  request_changes: (v) => {
    const to = madeBy(v);
    return { title: 'Request changes', confirmLabel: 'Request changes', more: [
      h('div', { class: 'field' }, h('label', { for: 'en-what', text: 'What has to change' }),
        h('textarea', { id: 'en-what', required: true, maxlength: '3500' })),
      line(to ? 'It goes to ' + nameOf(to) + ' as your message.' : 'murmur does not know which session made it, so nobody is told.')] };
  },
  ready: () => ({ title: 'Mark ready?', confirmLabel: 'Mark ready', more: [line('Reviews and agents may start on it.')] }),
  merge: (v) => ({ title: 'Merge?', confirmLabel: mergeLabel(v), more: [line('Into ' + v.into), v.beneath?.length ? along(v) : null] }),
};
/** The changes beneath it, which the merge takes along. */
const along = (v) => [line('Merged with it, in this order'), h('ol', { class: 'en-beneath', tabindex: '0' },
  v.beneath.map((c) => h('li', { text: nameOfReview({ repo: v.repo, pr: c.pr ?? c.number }) + ' ' + c.title })))];

const press = once(async (v, what) => {
  const seen = seenOf(v);
  const { title, confirmLabel, more = [] } = WINDOW[what](v);
  const body = h('div', { class: 'en-win' }, h('p', { class: 'muted', text: nameOfReview(v) + ' \u00b7 ' + v.head.slice(0, 7) }),
    h('p', { class: 'en-win-title', text: v.title }), more);
  const field = body.querySelector('textarea');
  if (field) {
    field.value = drafts.get(keyOf(v)) ?? '';
    field.addEventListener('input', () => drafts.set(keyOf(v), field.value));
  }
  if (await confirmDialog({ title, confirmLabel, body })) await send(v, what, field ? { text: field.value.trim() } : {}, seen);
});

const button = (label, cls, tip, key, off, onclick) =>
  h('button', { type: 'button', class: 'btn btn-s ' + cls, tip, 'data-k': key, disabled: off, onclick }, label);

/** For the box that says what stops it: what happened, the buttons that `may` names, or why there is none. */
export function decisions(v) {
  const key = keyOf(v);
  const off = isOff(key);
  const offered = buttonsOf(v);
  const none = whyNone(v);
  const past = v.past && !v.may.merge && v.status === 'open';
  return [said.has(key) ? h('p', { class: 'en-said', role: 'status', tabindex: '-1', 'data-k': 'said', text: said.get(key) }) : null,
    offered.length || past ? h('div', { class: 'en-acts' },
      offered.map((b) => button(b.label, b.main ? 'btn-primary' : 'btn-outline', 'Opens a window first', 'do:' + b.do, off, () => press(v, b.do))),
      past ? h('a', { class: 'lk', href: entireUrl(v), target: '_blank', rel: 'noopener noreferrer', tip: 'On entire.com, in a new tab',
        text: 'Merge past a gate on Entire' }) : null) : null,
    none ? h('p', { class: 'en-auto', text: none }) : null];
}

/** A finding's own: Reopen for a closed one, "Answer" for an open one (none while Entire merges it by itself). */
export function findingActs(v, f) {
  if (v.status !== 'open' || v.head === null) return null;
  const off = isOff(keyOf(v));
  const act = (what, text) => send(v, what, { review: f.review, finding: f.id, text }, seenOf(v));
  if (f.status !== 'open') {
    return h('div', { class: 'en-acts' }, button('Reopen', 'btn-ghost', 'Open it again', 'reopen:' + f.id, off, () => act('reopen', '')));
  }
  if (v.auto) return null;
  if (openField !== f.id) {
    return h('div', { class: 'en-acts' }, button('Answer', 'btn-ghost', 'Resolve or dismiss it', 'answer:' + f.id, off, () => {
      openField = f.id;
      opened = Date.now();
      page.paint();
      document.querySelector('[data-k="why:' + f.id + '"]')?.focus();
    }));
  }
  const input = h('input', { type: 'text', 'data-k': 'why:' + f.id, 'aria-label': 'Why (optional)', placeholder: 'Why (optional)', maxlength: '3500' });
  input.value = why.get(f.id) ?? '';
  input.addEventListener('input', () => why.set(f.id, input.value));
  // A double press on "Answer" must not land on these.
  const answer = (what) => () => { if (Date.now() - opened >= 400) act(what, input.value.trim()); };
  return h('div', { class: 'en-acts' }, h('span', { class: 'field en-why' }, input),
    button('Resolve', 'btn-outline', 'It is fixed or settled', 'resolve:' + f.id, off, answer('resolve')),
    button('Dismiss', 'btn-outline', 'It does not apply', 'dismiss:' + f.id, off, answer('dismiss')));
}
