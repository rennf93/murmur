/* Entire: the open reviews, and one of them beside the list. Entire is asked when the page opens, on Refresh and when the
   server says there is more, never by a timer. */
import { el, elsewhere, empty, h, icon, sk, skRow } from '../dom.js';
import { onRedraw, state } from '../state.js';
import { ago, nameOf, peerOf, plural, rel, timeEl } from '../format.js';
import { api } from '../api.js';
import { entire, review as reviewAt, session, thread, where } from '../links.js';
import { draw, failure, stateWord } from '../rows.js';
import { owed } from '../store.js';
import { decideSig, decisions, findingActs, leave, wire } from '../entire-decide.js';
import { closeLayer } from '../windows.js';
import { start } from '../frame.js';
import { ENTIRE, entireUrl, gateName, gatesOf, keyOf,
  nameOfReview, askOf, needing, needsHead, pullUrl, sections, stopSays, waitingUpdates, waitsSay } from '../entire-reviews.js';
import { askedSays, banner, headOf, tabLinks } from '../entire-head.js';
import { keepReviews } from '../entire-line.js';
import { memoriesTab, reloadShown, reviewMemory } from '../entire-memories-view.js';
import { agentsTab } from '../entire-agents-view.js';

const TABS = [
  // The count is taken at every paint, so the other places of murmur get each list this page has.
  { id: 'reviews', label: 'Reviews', tip: 'The open reviews on Entire', to: () => entire(), count: () => (keepReviews(list), top().length) },
  { id: 'memories', label: 'Memories', tip: 'What the agents wrote down', to: () => entire('memories'), tab: memoriesTab },
  { id: 'agents', label: 'Agents', tip: 'Whether the agents record and remember', to: () => entire('agents'), tab: agentsTab },
];
/** The open tab when it is not Reviews. */
let other = null;
const WIDE = window.matchMedia('(min-width: 1280px)');

/** The last answers: the list's, and one for each review looked at. */
let list = null;
const reviews = new Map();
let parts = null;
// Why a request of this page failed, per question: '' is the list, else a review's key.
const failed = new Map();
let words = '';
const opened = new Set();
/** The review the address names, or null. */
let current = null;
/** How far the list was scrolled when a review covered it. */
let left = 0;

const reviewOf = (args) => (args[0] === 'review' && args.length === 4 ? { owner: args[1], repo: args[2], number: Number(args[3]) } : null);
const rows = () => list?.value?.rows ?? [];
const top = () => needing(rows(), owed());

async function load(review, again) {
  // Entire is asked about each review of a group only once somebody opened it.
  const groups = [...opened];
  const query = new URLSearchParams({ ...(review ?? (groups.length ? { groups } : {})), ...(again ? { again: 1 } : {}) });
  const asks = review ? keyOf(review) : '';
  try {
    const got = await api('/api/entire/' + (review ? 'review' : 'reviews') + (query.size ? '?' + query : ''));
    // Two questions at once can be answered in the wrong order.
    if ((review ? reviews.get(asks) : list)?.at > (got.at ?? Infinity)) return;
    // One asked for before a group was opened knows nothing of it, and the next is on its way.
    if (!review && [...opened].some((id) => !groups.includes(id))) return;
    if (review) reviews.set(asks, got); else list = got;
    failed.delete(asks);
  } catch (e) {
    failed.set(asks, e);
  }
  paint();
}
const loadAll = (again) => Promise.all([load(null, again), current && load(current, again)]);

/** A plain press stays in this document, so Back comes back to the list as it was. */
function go(e, address) {
  if (elsewhere(e)) return;
  e.preventDefault();
  if (!current) left = parts.host.scrollTop;
  history.pushState(null, '', address);
  show();
}
function show() {
  const was = current;
  current = reviewOf(where().args);
  if (was && (!current || keyOf(current) !== keyOf(was))) leave();
  if (current) load(current);
  paint();
  if (WIDE.matches || (!was && !current)) return;
  parts.host.scrollTop = current ? 0 : left;
  (current ? parts.review.querySelector('h2') : parts.host)?.focus({ preventScroll: true });
}

const link = (to, text, tip, more) => h('a', { class: 'lk', href: to, tip, ...more }, text);
const out = (to, text, tip) => link(to, text, tip, { target: '_blank', rel: 'noopener noreferrer' });
const inner = (to, attrs, ...kids) => h('a', { href: to, onclick: (e) => go(e, to), ...attrs }, ...kids);
const quiet = (text) => h('p', { class: 'muted', text });

/** A session that murmur knows, with what it does now. */
function who(handle, key) {
  const p = peerOf(handle);
  return h('a', { class: 'en-who', href: session(handle), 'data-k': key + handle, tip: 'Open the session' },
    h('i', { class: 'en-dot ' + (p?.presence || '') + (p?.stopped ? ' stopped' : ''), 'aria-hidden': 'true' }),
    h('span', { class: 'clip', text: nameOf(handle) }),
    h('span', { class: 'muted', tip: p?.stopped, text: p ? stateWord(p) : 'Not on the bus' }));
}

const badge = (cls, text, tip) => h('span', { class: 'badge ' + cls, tip, text });
const fact = (...kids) => kids.filter(Boolean).flatMap((k, i) => (i ? [' \u00b7 ', k] : [k]));

/** The one thing to know about a review: what waits for the owner, else what is in its way. The normal case has no label. */
function mark(r, approval, asks) {
  if (approval) return badge('waiting', 'Waits for your approval', 'An approval is all that is missing');
  if (asks) {
    return h('a', { class: 'badge waiting', href: thread(asks.threadId, asks.id), 'data-k': 'ask:' + keyOf(r), tip: asks.firstLine,
      text: nameOf(asks.sender) + ' asks you' });
  }
  if (r.conflict === 'conflicting') return badge('waiting', 'Conflict', 'It conflicts with its base branch');
  return r.readiness === 'ready' ? badge('ok', 'Ready', 'Entire counts it as ready') : null;
}

function row({ row: r, approval, asks }, on) {
  const address = reviewAt(r.owner, r.repo, r.number);
  // Who asks stands first, so the label and the name below it are the same session.
  const [first, ...more] = r.group === 'progress' || asks ? [...new Set([asks?.sender, ...r.sessions])].filter(Boolean) : [];
  const node = h('div', { class: 'en-row', 'aria-current': on ? 'true' : null },
    inner(address, { class: 'en-main', 'data-k': 'r:' + keyOf(r), tip: 'Open this review' }, h('b', { text: r.title || 'No title' })),
    mark(r, approval, asks),
    h('span', { class: 'en-facts' }, fact(h('span', { tip: r.owner + '/' + r.repo + ', Entire ' + r.number, text: nameOfReview(r) }),
      r.conflict === 'unknown' && 'conflict not known yet', r.author && 'by ' + r.author, timeEl(r.at))),
    first ? h('span', { class: 'en-made' }, who(first, 'made:' + keyOf(r) + ':'),
      more.length ? h('span', { class: 'muted num', tip: more.map(nameOf).join(', '), text: '+' + more.length }) : null) : null);
  node.addEventListener('click', (e) => { if (!e.target.closest('a, button')) node.querySelector('.en-main').click(); });
  return node;
}

function waiting(of) {
  const n = waitingUpdates(of);
  return n ? h('span', { class: 'muted num', tip: 'Dependency updates where an approval is all that is missing',
    text: '\u00b7 ' + n + (n === 1 ? ' waits' : ' wait') + ' for your approval' }) : null;
}

const looking = (id) => (list.asking && opened.has(id) && rows().some((r) => r.group === id && r.approval === null)
  ? h('span', { class: 'muted', text: '\u00b7 still looking' }) : null);

function openGroup(id) {
  opened.add(id);
  // Until the server answers that it looks at them.
  list = { ...list, asking: true };
  paint();
  load(null);
}

function showUpdates() {
  openGroup('updates');
  const head = parts.body.querySelector('[data-k="g:updates"]');
  head.focus({ preventScroll: true });
  head.scrollIntoView({ block: 'start' });
}

function topHead({ title, updates }) {
  if (!title) return null;
  if (!updates) return h('h2', { class: 'en-h', text: title });
  return h('h2', { class: 'en-h en-except' }, title + ' ',
    h('button', { type: 'button', class: 'lk', tip: 'Show them', 'data-k': 'updates', onclick: showUpdates, text: updates }));
}

function group({ id, title, rows: of, open }, on) {
  if (id === 'progress' && !of.length && !words.trim()) return null;
  // While a search says what is shown, a press starts no look.
  const toggle = () => {
    if (!open && !words.trim()) return openGroup(id);
    opened.delete(id);
    return paint();
  };
  const count = h('span', { class: 'muted num', tip: 'Reviews in this group', text: String(of.length) });
  const button = () => h('button', { type: 'button', tip: open ? 'Hide these' : 'Show these', 'data-k': 'g:' + id, 'aria-expanded': String(open),
    onclick: toggle },
    h('span', null, title + ' ', count, ' ', waiting(of), looking(id)), h('span', { class: 'spacer' }), icon('down', 's'));
  const head = h('h2', { class: 'en-h' }, id === 'progress' ? [title + ' ', count] : button());
  return h('section', { class: 'en-group' }, head, open ? of.map((r) => row({ row: r, approval: r.approval }, on === keyOf(r))) : null,
    open && !of.length ? h('p', { class: 'en-note muted', text: words.trim() ? 'Nothing matches here.' : 'None.' }) : null);
}

function listBody() {
  const note = banner(list);
  if (!list?.value) return [note, !list || list.asking ? h('div', null, skRow(), skRow(), skRow()) : null];
  const need = top();
  const on = current && keyOf(current);
  const says = needsHead(rows(), need.length, list.asking, opened, !!words.trim());
  return [note,
    ...list.value.failed.map((f) => h('p', { class: 'en-trouble note-l', text: 'Could not ask about ' + f.project + ': ' + f.text })),
    h('section', { class: 'en-group en-top', 'aria-label': 'Needs you' }, topHead(says),
      need.map((n) => row(n, on === keyOf(n.row))), says.note ? h('p', { class: 'en-note muted', text: says.note }) : null),
    sections(rows(), need, words, opened).map((s) => group(s, on))];
}

const GATE = { passed: ['check', 'ok'], failed: ['x', 'bad'], waiting: ['clock', 'wait'], skipped: ['arrow', ''] };
const approvers = (g) => (g.by?.length ? ', by ' + g.by.map((r) => (r.you ? 'you' : r.login)).join(' and ') : '');
const count = (g) => (g.of === undefined ? '' : ', ' + g.done + ' of ' + g.of + approvers(g));
function gate(g, named) {
  const [mark, cls] = GATE[g.state];
  return h('li', { class: 'en-gate', tip: g.says }, h('span', { class: 'en-mark ' + cls }, icon(mark, 's')), h('b', { text: gateName(g.key) }),
    h('span', { class: 'muted', text: g.state + count(g) + (g.blocking ? '' : ', not blocking') }),
    g.says && g.key !== named && !/^(passed|skipped)$/.test(g.state) ? h('small', { text: g.says }) : null);
}

/** Entire goes on reporting gates after a merge, so only an open review has them. */
function gates(v) {
  const list = gatesOf(v);
  return list && section('Gates', null, list.length ? h('ul', null, list.map((g) => gate(g, v.stop?.key))) : quiet('None.'));
}

const section = (title, count, ...body) => h('section', { class: 'en-part', 'aria-label': title },
  h('h3', null, title + ' ', count === null ? null : h('span', { class: 'muted num', tip: 'Listed here', text: String(count) })), body);
/** A part of a review: its rows, "None.", or why it could not be asked. */
function piece(title, part, one) {
  if (part.trouble !== undefined) return section(title, null, h('p', { class: 'note-l', text: 'Could not ask: ' + part.trouble }));
  if (!part.list.length) {
    return h('section', { class: 'en-part en-none', 'aria-label': title }, h('h3', { text: title }), h('span', { class: 'muted', text: 'None' }));
  }
  return section(title, part.list.length, h('ul', null, part.list.map(one)));
}
const small = (...facts) => h('small', { class: 'muted', text: facts.filter(Boolean).join(' \u00b7 ') });
const severity = (s) => (s ? h('span', { class: 'badge', tip: 'How serious the reviewer found it', text: s }) : null);
const finding = (v) => (f) => h('li', null, h('p', null, severity(f.severity), ' ', f.text),
  small(f.file && f.file + (f.line ? ':' + f.line : ''), f.status, f.reason, f.by && 'by ' + f.by), findingActs(v, f));
const memory = (m) => h('li', null, reviewMemory(m, !!reviews.get(keyOf(current))?.value?.may.memories));
const stranger = (name) => h('span', { class: 'clip', text: name || 'A session murmur does not know' });
const maker = (m) => h('li', { class: 'en-maker' }, m.handle ? who(m.handle, 'by:') : stranger(m.name),
  h('span', { class: 'muted num', tip: 'Its share of this review', text: plural(m.commits, 'commit', 'commits') }));
const talk = (t) => h('li', null, link(thread(t.threadId), t.label, 'A thread that names one of its commits', { 'data-k': 't:' + t.threadId }));

const waits = (v) => h('p', { class: v.waiting && v.upload !== 'off' ? 'note-l' : 'muted en-note', text: waitsSay(v) });

function headLine(v) {
  const pull = pullUrl(v);
  return h('p', { class: 'en-line' }, h('span', { class: 'num', tip: v.owner + '/' + v.repo + ', Entire ' + v.number, text: nameOfReview(v) }),
    h('span', { class: 'en-branch', text: v.branch + ' to ' + v.base }),
    v.head ? h('code', { text: v.head.slice(0, 7) }) : null, h('span', { class: 'spacer' }),
    pull ? out(pull, 'Pull request', 'On GitHub, in a new tab') : null, out(entireUrl(v), 'Open in Entire', 'On entire.com, in a new tab'));
}
/** The session's message that waits for the owner, as the list found it, with the sessions that made the commits. */
function asked(v) {
  const row = list?.value?.rows.find((r) => keyOf(r) === keyOf(v));
  const ask = askOf([...(row?.sessions ?? []), ...(v.made.list ?? []).map((m) => m.handle)], owed());
  return ask ? h('p', { class: 'en-ask' }, link(thread(ask.threadId, ask.id), nameOf(ask.sender) + ' asks you: ' + ask.firstLine,
    'Open the message', { 'data-k': 'asked' })) : null;
}
function detail(v) {
  const ready = !v.stop && v.status === 'open' && !!v.head;
  return [h('h2', { tabindex: '-1', text: v.title || 'No title' }), headLine(v),
    h('div', { class: 'en-stop' + (ready ? ' ok' : '') }, asked(v), h('p', { text: stopSays(v) }),
      v.auto && v.status === 'open' ? h('p', { class: 'en-auto' }, 'Entire merges it by itself once its gates pass. Approve and merge it there.') : null,
      decisions(v)),
    gates(v),
    piece('Findings', v.findings, finding(v)), piece('Memories', v.memories, memory),
    h('div', { class: 'en-by' }, piece('Made by', v.made, maker), waits(v)),
    piece('Threads', { list: v.threads }, talk)];
}

function reviewBody() {
  // Only a wide screen shows it, beside a list there is something to pick from.
  if (!current) return rows().length ? empty('branch', 'No review selected', 'Pick a review from the list.') : [];
  const asked = reviews.get(keyOf(current));
  const back = inner(entire(), { class: 'en-back lk', 'data-k': 'back', tip: 'Back to the list' }, icon('left', 's'), 'All reviews');
  if (asked?.value) return [back, banner(asked), detail(asked.value)];
  const title = h('h2', { tabindex: '-1', text: current.owner + '/' + current.repo });
  const why = failed.get(keyOf(current));
  if (!asked && why) return [back, title, failure(why, () => load(current))];
  return [back, title, banner(asked),
    !asked || asked.asking ? h('div', null, sk('60%', '1rem'), skRow(), skRow()) : null];
}

function paint() {
  if (!parts) return other?.paint();
  const count = TABS.map((t) => t.count?.());
  draw(parts.tabs, JSON.stringify(count), () => tabLinks(TABS, 'reviews', count, go));
  parts.asked.textContent = askedSays(current ? reviews.get(keyOf(current)) : list, failed.has(current ? keyOf(current) : ''));
  parts.host.classList.toggle('en-open', !!current);
  parts.bar.hidden = !!list?.trouble && !list.value;
  const peers = state.peers.map((p) => [p.handle, p.presence, p.stopped]);
  const asks = owed().map((m) => [m.id, m.sender]);
  const key = current && keyOf(current);
  if (failed.has('') && !list) {
    delete parts.body.dataset.sig;
    parts.body.replaceChildren(failure(failed.get(''), () => loadAll()));
    return;
  }
  draw(parts.body, JSON.stringify([list, words, [...opened], key, peers, asks]), listBody);
  const shown = key ? [key, reviews.get(key), failed.get(key)?.message, decideSig(key), list, peers, asks] : [rows().length > 0];
  draw(parts.review, JSON.stringify(shown), reviewBody);
}

function build(host) {
  const search = h('input', { type: 'search', 'aria-label': 'Search reviews by title, repository or number', placeholder: 'Title, repository or number',
    autocomplete: 'off', spellcheck: 'false' });
  search.addEventListener('input', () => { words = search.value; paint(); });
  // An opened memory is asked again with the review it stands in.
  const head = headOf(() => Promise.all([loadAll(true), reloadShown(true)]));
  const body = h('div', { class: 'en-body' });
  const review = h('section', { class: 'panel en-review', 'aria-label': 'Review' });
  const bar = h('div', { class: 'tbar' }, h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), search));
  host.replaceChildren(h('div', { class: 'page-in' }, head.node,
    h('div', { class: 'en-cols' }, h('section', { class: 'panel en-list', 'aria-label': 'Reviews' }, bar, body), review)));
  parts = { host, tabs: head.tabs, asked: head.asked, bar, body, review };
}

wire({ shown: (key) => reviews.get(key), again: (review) => Promise.all([load(null), load(review)]), paint });
// Back leaves what an open window was about, on every tab.
window.addEventListener('popstate', () => {
  closeLayer(el.confirmLayer);
  if (parts) show();
});
onRedraw('entire', (part) => {
  if (part === 'reviews' && parts) load(null);
  else if (current && part === 'review/' + keyOf(current)) load(current);
});
onRedraw('inbox', paint);
onRedraw('people', paint);

start({
  id: 'entire',
  every: 4000,
  asks: ['status', 'inbox'],
  open(host) {
    const tab = TABS.find((t) => t.id === where().args[0])?.tab;
    if (tab) {
      other ??= tab(host, TABS);
      return other.load();
    }
    if (!parts) build(host);
    current = reviewOf(where().args);
    paint();
    return loadAll();
  },
  /* The frame's ten seconds only repaint. An answer still awaited is read again, in case its event was missed. */
  refresh() {
    if (list?.asking) load(null);
    other?.refresh();
    if (current && reviews.get(keyOf(current))?.asking) load(current);
    paint();
  },
});
