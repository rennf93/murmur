/* The commits of a thread, a session or a hash: the list, and the window one of them opens. Everything a commit says is text from
   outside: it is only ever textContent, and the one link built from it is checked first. */
import { h, icon } from './dom.js';
import { api } from './api.js';
import { SHORT, companyOf, fmtN, nameOf, plural, timeEl } from './format.js';
import { session, settings, thread } from './links.js';
import { entireLine } from './entire-line-view.js';
import { win } from './new-group.js';
import { muted } from './rows.js';
import { state } from './state.js';
import { unfold } from './unfold.js';
import { copyBtn } from './windows.js';

const FILES = 50;
const REPO = /^(?!\.)[\w.-]+\/(?!\.)[\w.-]+$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/* Marks that turn the reading direction: they can make a file name read as another one. */
const TURNS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export const plain = (text) => String(text).replace(TURNS, '');
const text = (tag, said, cls) => h(tag, { class: 'cm-text' + (cls ? ' ' + cls : ''), text: plain(said) });
const who = (handle) => (handle === state.owner ? 'you' : nameOf(handle));
const tokens = (c) => [c.fresh == null ? null : SHORT.format(c.fresh) + ' new tokens',
  c.cached == null ? null : SHORT.format(c.cached) + ' from cache'].filter(Boolean).join(', ');
// A verdict on an older version says nothing about this one: the row counts the newest only.
const counted = (c, verdict) => c.verdicts.filter((v) => v.verdict === verdict && !v.earlier).length;
const verdicts = (c) => [['agree', 'agreed'], ['disagree', 'disagreed']]
  .flatMap(([verdict, word]) => (counted(c, verdict) ? [counted(c, verdict) + ' ' + word] : [])).join(', ');

function row(c) {
  const facts = [c.repo, plural(c.filesTotal, 'file', 'files'), tokens(c), c.sessions.map(who).join(', '), verdicts(c),
    c.earlier ? 'and ' + plural(c.earlier, 'earlier version', 'earlier versions') : null].filter(Boolean).join(' \u00b7 ');
  return h('li', null, h('button', { type: 'button', class: 'cm-row', 'data-k': 'c:' + c.sha, tip: 'Files, verdicts and what stayed open',
    onclick: () => openCommit(c) }, h('code', { text: c.sha.slice(0, 10) }), timeEl(c.at, 'muted num'), text('b', c.title), text('small', facts)));
}
export const rows = (commits) => h('ul', { class: 'cm-list' }, commits.map(row));

/** An answer of /api/commits, or why it lists nothing. How many there are is said by the heading above. */
function listed({ on, commits, reason }) {
  if (!on) return [muted('Commits are off.'), h('a', { class: 'lk', href: settings(), tip: 'Switch commits on', text: 'Open Settings' })];
  return [commits.length ? rows(commits) : muted('No commit found yet.'), reason ? muted(plain(reason)) : null].filter(Boolean);
}
function load(get, show = listed) {
  const node = h('div', { class: 'cm-part' }, muted('Loading'));
  get().then((res) => node.replaceChildren(...show(res))).catch((e) => node.replaceChildren(muted(e.message)));
  return node;
}
const ask = (query) => api('/api/commits?' + new URLSearchParams(query));
// The rest of a list, behind a button that puts it at its end. label: a line above it there.
function rest(list, items, text, tip, label) {
  const more = h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'all', text, tip, onclick: () => {
    if (label) list.append(h('li', { class: 'cm-label', text: label }));
    list.append(...items);
    more.parentNode.remove();
    // The button went: the focus goes to the first one it brought.
    (items[0].querySelector('button') ?? items[0].querySelector('a')).focus();
  } });
  return h('div', { class: 'set-row end' }, more);
}

/* Of a thread: the commits its messages name, and the others of its sessions on a press. */
function ofThread(res) {
  if (!res.on) return listed(res);
  const named = res.commits.filter((c) => c.named);
  const others = res.commits.filter((c) => !c.named);
  const list = rows(named);
  return [named.length ? null : muted('No message here names a commit.'), list,
    others.length ? rest(list, [...rows(others).children], fmtN(others.length) + ' more made by its sessions meanwhile', 'List them here',
      'Made by its sessions meanwhile') : null,
    res.reason ? muted(plain(res.reason)) : null].filter(Boolean);
}
/** The part of the thread details, shut until pressed. t: the thread, which keeps the one answer for its number and its list.
    seen: whether the heading is on screen; where it is not, nothing is asked. */
export function commitsFold(t, seen) {
  const key = 'commits:' + t.id;
  const count = h('span', { class: 'num' });
  const toggle = h('button', { type: 'button', 'data-k': key, tip: 'Show or hide this part' }, 'Commits', count, icon('right', 'xs'));
  const once = async () => {
    t.commitsAsked ??= ask({ thread: t.id }).catch((e) => { t.commitsAsked = null; throw e; });
    const res = await t.commitsAsked;
    if (res.on) count.textContent = fmtN(res.commits.filter((c) => c.named).length);
    return res;
  };
  // A number that cannot be had is left out; the press says why.
  if (seen) once().catch(() => {});
  return [toggle, unfold(key, toggle, () => load(once, ofThread), t)];
}

// How many stand in a card before the rest is asked for.
const FIRST = 5;
/** The card of a session: asked once, the newest first. count: the number beside the card's title. */
export function commitsCard(query, count) {
  return load(() => ask(query), (res) => {
    if (res.on) count.textContent = fmtN(res.commits.length);
    const nodes = listed(res);
    if (res.on && res.commits.length > FIRST) {
      const all = res.commits;
      const list = rows(all.slice(0, FIRST));
      nodes.splice(0, 1, list, rest(list, [...rows(all.slice(FIRST)).children], 'Show all ' + fmtN(all.length), 'List the rest here'));
    }
    return nodes;
  });
}

/* ---------- one commit ---------- */

function points({ open, dropped, model, at, tokens: spent }) {
  const list = (title, lines) => [h('h4', { text: title }),
    lines.length ? h('ul', null, lines.map((line) => text('li', line))) : muted('Nothing found')];
  return h('div', { class: 'cm-points' }, list('Still open', open), list('Tried and dropped', dropped),
    h('p', { class: 'muted' }, plain(model) + ', ', timeEl(at), ', ' + fmtN(spent) + ' tokens'));
}
/* Why it cannot be asked, or null. */
function whyNot(d, view) {
  if (!view || view.remote || view.here === false) return 'What stayed open can be asked only on the computer that runs murmur.';
  return d.cost === undefined ? plain(d.why || '') : null;
}
function stayedOpen(d, view) {
  const answer = h('div', null, d.points ? points(d.points) : null);
  const why = whyNot(d, view);
  if (why !== null) return why ? [answer, muted(why)] : [answer];
  const said = h('p', { class: 'muted', role: 'status' });
  const company = companyOf(view);
  const label = () => (d.points ? 'Ask again' : 'What stayed open?') + ' (about ' + fmtN(d.cost) + ' tokens)';
  let busy = false;
  const ask = h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'ask', text: label(),
    tip: company ? 'Goes to ' + plain(company) : 'Read on your network: nothing leaves it', onclick: async () => {
      if (busy) return;
      busy = true;
      ask.textContent = 'Asking...';
      said.textContent = '';
      try {
        const got = await api('/api/commit/open', { method: 'POST', body: { repo: d.repo, sha: d.sha } });
        if (got.ok) { d.points = got.points; answer.replaceChildren(points(got.points)); }
        else said.textContent = 'It did not work: ' + plain(got.reason) + '.';
      } catch (e) { said.textContent = e.message; }
      busy = false;
      ask.textContent = label();
    } });
  return [answer, muted(company ? 'The text of its sessions goes to ' + plain(company) + '.' : 'Read on your network: nothing leaves it.'), ask, said];
}
const copied = (what, value) => [h('code', { class: 'cm-text', text: plain(value) }), copyBtn(what, value)];
function github(d) {
  if (d.github !== true || !REPO.test(d.repo) || !SHA.test(d.sha)) return null;
  return h('a', { class: 'btn btn-outline btn-s', href: 'https://github.com/' + d.repo + '/commit/' + d.sha, target: '_blank',
    rel: 'noopener noreferrer', tip: 'This commit on github.com', text: 'Open on GitHub' });
}
const verdictRow = (v) => h('li', { tip: v.several ? 'The message names several commits and counts for each' : null },
  who(v.sender) + (v.verdict === 'agree' ? ' agreed, ' : ' disagreed, ') + (v.earlier ? 'on an earlier version, ' : ''), timeEl(v.at), ' ',
  h('a', { class: 'lk', href: thread(v.threadId, v.messageId), tip: 'Open that message', text: 'm' + v.messageId }),
  v.several ? ' (several)' : null);
const part = (title, list, none) => [h('h3', { text: title }), list.length ? h('ul', null, list) : muted(none)];

const threadRow = (t) => h('li', null, h('a', { class: 'lk cm-text', href: thread(t.threadId), tip: 'Open this thread', text: plain(t.label) }),
  h('small', { text: t.named ? ' names this commit' : ' its session was in this thread' }));
function threadsPart(threads) {
  const named = threads.filter((t) => t.named);
  const others = threads.filter((t) => !t.named);
  const list = h('ul', null, named.map(threadRow));
  if (!others.length) return [h('h3', { text: 'Threads' }), named.length ? list : muted('No thread.')];
  return [h('h3', { text: 'Threads' }), named.length ? null : muted('No message names this commit.'), list,
    rest(list, others.map(threadRow), fmtN(others.length) + ' more its sessions were in', 'List them here')];
}

function detail(d, view) {
  const fact = (name, ...value) => [h('dt', { text: name }), h('dd', null, value)];
  const shown = d.files.slice(0, FILES);
  const more = d.filesTotal - shown.length;
  return [
    text('p', d.title, 'cm-title'),
    entireLine({ repo: d.repo, branch: d.branch }),
    h('dl', { class: 'kv' }, fact('Repository', text('span', d.repo)), d.branch ? fact('Branch', text('span', d.branch)) : null,
      fact('Commit', copied('full hash', d.sha)), fact('When', timeEl(d.at)), tokens(d) ? fact('Tokens', tokens(d)) : null,
      d.checkpoint ? fact('Checkpoint', copied('checkpoint', d.checkpoint)) : null,
      d.earlier ? fact('Versions', 'and ' + plural(d.earlier, 'earlier version', 'earlier versions')) : null),
    github(d),
    part('Files', shown.map((file) => text('li', file)), 'No files.'),
    more > 0 ? muted('and ' + fmtN(more) + ' more') : null,
    part('Sessions', d.sessions.map((s) => h('li', null, h('a', { class: 'lk', href: session(s), tip: 'Open this session', text: nameOf(s) }))),
      'No session is known.'),
    threadsPart(d.threads),
    part('Verdicts', d.verdicts.map(verdictRow), 'No verdict yet.'),
    h('h3', { text: 'What stayed open' }), stayedOpen(d, view),
  ].flat(Infinity).filter(Boolean);
}
export function openCommit(c) {
  const body = h('div', { class: 'cm-detail' }, muted('Loading'));
  win('Commit ' + c.sha.slice(0, 10), [body]);
  Promise.all([api('/api/commit?' + new URLSearchParams({ repo: c.repo, sha: c.sha })), api('/api/assistant').catch(() => null)])
    .then(([d, view]) => body.replaceChildren(...detail(d, view))).catch((e) => body.replaceChildren(muted(e.message)));
}
