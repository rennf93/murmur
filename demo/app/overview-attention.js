/* "Needs attention": the owner's inbox oldest first, then problems, then questions nobody answered between sessions.
   Rows are kept by key and never rebuilt, so an open answer box keeps its text and the focus. */
import { h, icon, empty, reduced } from './dom.js';
import { api, brokerAway } from './api.js';
import { onRedraw, redraw, state } from './state.js';
import { owed } from './store.js';
import { ago, isArchived, nameOf, plural, subjectParts } from './format.js';
import { chat, health, session, thread } from './links.js';
import { toList } from './jump.js';
import { cut } from './overview-rules.js';
import { announce } from './windows.js';
import { answeredElsewhere, answerTouched, focusAnswer, keepAnswer, loadQuestion, makeAnswer, startWith } from './overview-answer.js';
import { answerButtons, drawButtons, takeBack } from './answer-press.js';
import { yesNoSentence } from './answers.js';

const MOST = 6;
const PAIR_AFTER = 30 * 60 * 1000;
const FOLD_MS = 250;

/** What the rail counts on Health, one row each. */
export function problemRows() {
  const a = state.health;
  if ((state.healthError && brokerAway(state.healthError))) {
    return [{ key: 'p:down', kind: 'problem', icon: 'alert', tone: 'bad', title: 'The broker is not running',
      sub: 'Nothing is delivered until it is back', go: health() }];
  }
  if (!a || a.version === null) return [];
  const rows = a.version === a.dashboard ? [] : [{ key: 'p:version', kind: 'problem', icon: 'alert', tone: 'warn', title: 'The broker still runs ' + a.version,
    sub: 'Restart it to use everything here', go: health() }];
  return rows.concat(a.near.sessions.map((s) => ({ key: 'p:near:' + s.handle, kind: 'problem', from: s.handle, icon: 'alert', tone: 'bad',
    title: nameOf(s.handle) + ' has ' + s.backlog + ' of ' + s.limit + ' messages waiting',
    sub: 'At ' + s.limit + ', new messages to it are refused', go: session(s.handle) })));
}
/** Sessions waiting on sessions for over half an hour. The owner's rows and archived answerers are left out. */
export function pairRows(now) {
  const a = state.health;
  if (!a || a.version === null) return [];
  return a.waiting.flatMap((w) => {
    const on = w.on.filter((x) => x !== state.owner && !isArchived(x));
    if (w.from === state.owner || !on.length || now - w.since < PAIR_AFTER) return [];
    return [{ key: 'w:' + w.messageId, kind: 'waiting', from: w.from, messageId: w.messageId, threadId: w.threadId, since: w.since,
      icon: 'clock', tone: 'warn', title: on.map(nameOf).join(', ') + (on.length > 1 ? ' have' : ' has')
      + ' not answered ' + nameOf(w.from) + ' in ' + (w.subject || '(no subject)'),
    sub: 'Question sent ' + ago(w.since), go: thread(w.threadId, w.messageId) }];
  });
}
function askItem(m) {
  const asked = m.kind === 'question' || m.kind === 'action' ? ' asked you ' : ' wrote to you ';
  return { key: 'm:' + m.id, ask: m, kind: m.kind, from: m.sender, messageId: m.id, threadId: m.threadId, since: m.createdAt,
    icon: m.kind === 'action' ? 'check' : 'inbox', tone: 'you',
    title: subjectParts(null, m.firstLine).text || '(no subject)', sub: nameOf(m.sender) + asked + ago(m.createdAt), go: thread(m.threadId, m.id) };
}
const every = (now) => owed().map(askItem).concat(problemRows(), pairRows(now));
/** Every row before the cut, in the page's order, as an export lists them. */
export const attentionRows = (now) => every(now).map((x) => ({
  what: x.title, from: x.from, kind: x.kind, messageId: x.messageId, threadId: x.threadId, since: x.since }));
function wanted(now) {
  const unseen = state.inbox ? state.inbox.unreadTotal - owed().length : 0;
  return cut(every(now), unseen, MOST);
}
/* One list: rows by key, at most one box open. */
const list = { host: null, rows: new Map(), open: null,
  mine: h('a', { class: 'att att-more', tip: 'See the rest in Chat', onclick: () => toList({}) }),
  other: h('a', { class: 'att att-more', tip: 'See them on Health' }) };
/** The inbox has first lines only, and the text says which answers fit: read for a row, and again when the words change. */
async function readText(row) {
  const { id, threadId } = row.item.ask;
  // Without it the row has its Answer button; a later paint of the list tries again.
  const read = row.reading = api('/api/thread?threadId=' + threadId + '&messageId=' + id + '&full=1').catch(() => null);
  const res = await read;
  // The words changed while these were on the way.
  if (row.reading !== read) return;
  row.reading = null;
  row.text = res?.messages.find((m) => m.id === id)?.body ?? null;
  paintActs(row);
}
/** They stand in a line of their own, so that a press moves none of them. The open box has its own. */
function paintActs(row) {
  const { ask, title } = row.item;
  const m = row.text === null || list.open === row ? null : { id: ask.id, kind: ask.kind, body: row.text };
  drawButtons(row.acts, m ? answerButtons(m, () => openBox(row), []) : []);
  // A Yes answers one sentence: it is on screen whole, in the title or above the buttons.
  const said = m && yesNoSentence(m);
  const inTitle = !!said && title.includes(subjectParts(null, said).text);
  row.title.classList.toggle('whole', inTitle);
  row.said.hidden = !said || inTitle;
  row.said.textContent = row.said.hidden ? '' : said;
}
function makeRow(item) {
  const title = h('b');
  const sub = h('small');
  const link = h('a', { class: 'att-t', href: item.go, 'data-k': item.key, tip: 'Open where it happened' }, title, sub);
  const button = item.ask ? h('button', { type: 'button', class: 'btn btn-outline btn-s', 'aria-expanded': 'false', tip: 'Answer without leaving this page' },
    'Answer')
    : h('a', { class: 'btn btn-outline btn-s', href: item.go, tip: 'Open where it happened' }, 'Open');
  const head = h('div', { class: 'att' }, h('span', { class: 'att-i ' + item.tone }, icon(item.icon, 's')), link, button);
  const row = { item, title, sub, link, button, said: h('p', { class: 'ask-said', hidden: true }), acts: h('div', { class: 'ask-acts' }),
    text: null, reading: null, box: h('div', { class: 'collapse-in' }),
    fold: null, answer: null };
  row.fold = h('div', { class: 'collapse' }, row.box);
  row.node = h('div', { class: 'ask' }, head, item.ask ? [row.said, row.acts, row.fold] : null);
  if (item.ask) {
    button.addEventListener('click', () => (list.open === row ? closeBox() : openBox(row)));
  }
  return row;
}
function fill(row, item) {
  const was = row.item.ask;
  row.item = item;
  row.left = false;
  row.title.textContent = item.title;
  row.sub.textContent = item.sub;
  row.link.href = item.go;
  if (!item.ask) row.button.setAttribute('href', item.go);
  row.button.setAttribute('aria-label', (item.ask ? 'Answer: ' : 'Open: ') + item.title);
  // A page that was away hears of new words by the first line.
  if (was && was.firstLine !== item.ask.firstLine) redraw('edited', was.id);
}
export function closeBox() {
  const row = list.open;
  if (!row) return;
  list.open = null;
  if (!row.answer.sending) keepAnswer(row.answer);
  row.fold.classList.remove('open');
  row.button.setAttribute('aria-expanded', 'false');
  row.box.inert = true;
  if (row.box.contains(document.activeElement)) row.button.focus();
  paintActs(row);
  // What it asked was answered elsewhere: it stayed only for the text in the box.
  if (row.left) drop(row);
}
function openBox(row) {
  closeBox();
  const pressed = takeBack(row.item.ask.id);
  row.answer = makeAnswer(row.item.ask, () => sent(row), () => { closeBox(); row.button.focus(); });
  row.box.replaceChildren(row.answer.node);
  row.box.inert = false;
  list.open = row;
  if (pressed) startWith(row.answer, pressed);
  paintActs(row);
  row.button.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => { row.fold.classList.add('open'); focusAnswer(row.answer); });
}
/** The row goes; the focus it held, or the owner's own send, moves to the next one's button. */
function drop(row, answered) {
  if (list.rows.get(row.item.key) !== row) return;
  list.rows.delete(row.item.key);
  if (list.open === row) list.open = null;
  const had = row.node.contains(document.activeElement) || (answered && document.activeElement === document.body);
  const next = row.node.nextElementSibling || row.node.previousElementSibling;
  if (had) (next?.querySelector('.btn') || next || list.host.closest('.panel').querySelector('h2')).focus();
  const gone = () => { row.node.remove(); if (!list.rows.size) paintAttention(list.host); };
  if (reduced) { gone(); return; }
  row.node.inert = true;
  row.node.style.overflow = 'hidden';
  row.node.animate([{ height: row.node.offsetHeight + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: FOLD_MS, easing: 'ease' })
    .finished.then(gone, gone);
}
function sent(row) {
  announce('Answered and marked done.');
  drop(row, true);
}
/** A row no longer wanted: an open box with text stays and says it was answered. */
function leave(row) {
  const a = row.answer;
  if (a && list.open === row) {
    if (a.sending) return;
    if (answerTouched(a)) { row.left = true; answeredElsewhere(a); return; }
  }
  drop(row);
}
/** Puts the rows in order around one that is on its way out, which stays where it is. */
function place(host, nodes, end) {
  const stays = (n) => !!n && n !== end && !nodes.includes(n);
  let at = host.firstElementChild;
  for (const n of nodes) {
    while (stays(at)) at = at.nextElementSibling;
    if (n === at) at = at.nextElementSibling;
    else host.insertBefore(n, at);
  }
}
/** The links under the rows stay where they are from one paint to the next, so one that has the focus keeps it. */
function tails(host, mine, other) {
  const want = [[list.mine, mine, plural(mine, 'more for you', 'more for you'), chat()],
    [list.other, other, plural(other, 'more problem or question', 'more problems and questions'), health()]];
  for (const [link, n, text, href] of want) {
    if (!n) { link.remove(); continue; }
    link.textContent = text;
    link.setAttribute('href', href);
    if (link.parentNode !== host) host.insertBefore(link, link === list.mine && list.other.parentNode === host ? list.other : null);
  }
}
/** Returns how many rows there are, those shown and those behind the links. */
export function paintAttention(host) {
  list.host = host;
  const { shown, mine, other } = wanted(Date.now() + state.skew);
  const keys = new Set(shown.map((x) => x.key));
  for (const [key, row] of list.rows) if (!keys.has(key)) leave(row);
  const nodes = shown.map((item) => {
    const row = list.rows.get(item.key) || makeRow(item);
    list.rows.set(item.key, row);
    fill(row, item);
    if (item.ask && row.text === null && !row.reading) readText(row);
    return row.node;
  });
  host.querySelector(':scope > .empty')?.remove();
  place(host, nodes, [list.mine, list.other].find((n) => n.parentNode === host));
  tails(host, mine, other);
  if (!host.childElementCount) host.append(empty('check', 'Nothing needs you.'));
  return shown.length + mine + other;
}
onRedraw('pressed', (id) => { const row = list.rows.get('m:' + id); if (row) paintActs(row); });
// New words: no button stands until they are read.
onRedraw('edited', (id) => {
  const row = list.rows.get('m:' + id);
  if (!row) return;
  const had = row.acts.contains(document.activeElement);
  row.text = null;
  paintActs(row);
  if (had) row.button.focus();
  readText(row);
  if (list.open === row) loadQuestion(row.answer);
});
