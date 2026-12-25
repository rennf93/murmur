/* What opens under a number of the Usage page: the sessions, messages or threads that make it. */
import { h, icon } from './dom.js';
import { api } from './api.js';
import { SHORT, fmtN, momentOf, nameOf, peerOf, plural } from './format.js';
import { search, thread, withAsked } from './links.js';
import { avatar } from './people.js';
import { OLD, muted } from './rows.js';
import { unfold } from './unfold.js';
import { lasted } from './usage-story.js';
import { tokens } from './usage-sums.js';

const short = (n) => (n < 0 ? '-' : '') + SHORT.format(Math.abs(n));
const LARGEST = 'By session, the largest first.';
/* What each session has of a number: the line, the value, and the value as shown. */
const BY_SESSION = {
  lookup: [LARGEST, (s) => tokens(s.parts.lookup), short],
  card: [LARGEST, (s) => tokens(s.parts.card), short],
  shortened: [LARGEST, (s) => tokens(s.parts.shortened), short],
  own: [LARGEST, (s) => -tokens(s.parts.own), short],
  net: [LARGEST, (s) => tokens(s.left), short],
  murmur: ['What was read, by session, the largest first.', (s) => tokens(s.parts.full), short],
  found: ['By session, the most first.', (s) => s.parts.found, (n) => plural(n, 'time', 'times')],
};
const BY_THREAD = 'What was read, by thread, the largest first.';
/* What the broker is asked for: the line, what stands on the right, and the kinds of the way on. */
const ASKED = {
  tools: ['The newest first.', (r) => plural(r.n, 'delivery', 'deliveries')],
  copies: ['With two or more readers, the most first.', (r) => plural(r.n, 'reader', 'readers')],
  quiet: ['The newest first.', (r) => plural(r.n, 'reader', 'readers'), 'fyi,status', 'All of them in Search'],
  waited: ['The longest wait first.', (r) => 'waited ' + lasted(r.n)],
  asked: ['Open ones first.', (r) => h('span', { class: 'badge' + (r.n ? ' ok' : ''), text: r.n ? 'Answered' : 'Open' }),
    'question', 'All questions in Search'],
  once: [BY_THREAD, (r) => short(tokens(r.n))],
  last50: [BY_THREAD, (r) => short(tokens(r.n))],
  whole: [BY_THREAD, (r) => short(tokens(r.n))],
};

/* The broker cuts a first line at 100 characters. */
const cutAt = (first) => (first.length < 100 ? first : first + '\u2026');
const link = ({ name, key, href, face, title, small, right, says, tip }) => h('a', { class: 'att', href, tip, 'data-k': 'ubr:' + name + ':' + key },
  face, h('span', { class: 'att-t' }, h('b', { text: title }), small ? h('small', { text: small }) : null),
  h('span', { class: 'muted num', tip: says }, right));
/* What the number on the right of a row counts. */
const RIGHT = { tools: 'Deliveries to or from another tool', copies: 'Sessions that read it', quiet: 'Sessions that got the card',
  waited: 'How long it waited', asked: 'Whether anyone has answered' };

function listed(line, rows, total, what, way) {
  if (!rows.length) return [muted('Nothing to show here.')];
  const shown = total > rows.length ? ' ' + rows.length + ' of ' + fmtN(total) + ' ' + what + ' shown.' : '';
  return [h('p', { class: 'muted', text: line + shown }), h('div', null, rows), way];
}

function bySession(name, { data, to }) {
  if (data.sessions.some((s) => !s.parts)) return [muted(OLD)];
  const [line, of, show] = BY_SESSION[name];
  const all = data.sessions.map((s) => [s.handle, of(s)]).filter(([, n]) => n).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const rows = all.slice(0, 8).map(([handle, n]) => link({ name, key: handle, href: to(handle), tip: 'Show this session alone',
    face: avatar(handle, '', peerOf(handle)?.presence), title: nameOf(handle), right: show(n),
    says: show === short ? fmtN(Math.abs(n)) + ' tokens, estimate' : 'Times it was looked up again' }));
  return listed(line, rows, all.length, 'sessions');
}

function answered(name, res, { days, group, narrow }) {
  if (!res.rows) return [muted(OLD)];
  const [line, right, kinds, words] = ASKED[name];
  const says = (r) => RIGHT[name] || fmtN(tokens(r.n)) + ' tokens, estimate';
  const rows = res.rows.map((r) => link(r.id
    ? { name, key: r.id, href: thread(r.threadId, r.id), title: cutAt(r.first), small: nameOf(r.sender) + ', ' + momentOf(r.at), right: right(r),
      says: says(r), tip: 'Open this message' }
    : { name, key: r.threadId, href: thread(r.threadId), title: cutAt(r.first), small: 't' + r.threadId, right: right(r), says: says(r),
      tip: 'Open this thread' }));
  // Search has no filter for one session's conversations or one past day.
  const way = kinds && !narrow ? h('a', { class: 'btn btn-outline btn-s', 'data-k': 'ubr:' + name + ':all', text: words,
    tip: 'Search for every one of these messages',
    href: withAsked(search(), { kinds, group, since: days === 7 ? 'week' : '' }) }) : null;
  return listed(line, rows, res.total, res.rows[0]?.id ? 'messages' : 'threads', way);
}

function part(name, at) {
  const node = h('div', { class: 'u-part' });
  if (BY_SESSION[name]) node.append(...bySession(name, at).filter(Boolean));
  else {
    node.append(muted('Loading'));
    api('/api/usage?' + at.query + '&of=' + name).then((res) => node.replaceChildren(...answered(name, res, at).filter(Boolean)))
      .catch((e) => node.replaceChildren(muted(e.message)));
  }
  return node;
}

/** A button that opens what is behind `name`, and the part it opens. at: the numbers shown, their query, when they were counted
    and the page's address, which the links to sessions carry on. */
export function behind(name, at, cls, ...kids) {
  const toggle = h('button', { type: 'button', class: cls, 'data-k': 'ub:' + name, tip: 'Show or hide what is behind this number' }, kids, icon('down', 'xs'));
  return [toggle, unfold('ub:' + name, toggle, () => part(name, at), ' ' + (BY_SESSION[name] ? at.here : at.query) + ' ' + at.counted)];
}
