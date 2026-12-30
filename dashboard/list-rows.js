/* The rows the thread list shows, from the shared data, and what an address says about which. */
import { state } from './state.js';
import { KINDS, lineUnder, nameOf } from './format.js';
import { withAsked } from './links.js';
import { headGroups } from './group-facts.js';
import { clearFilters, setFilter, setPeerQuery, setPeopleTab, setPersonFilter, setViewName, setWords, toggleKind } from './store.js';
import { givenName } from './thread-name.js';
import { prefs } from './prefs.js';

const SHOWS = ['open', 'resolved', 'archived', 'all'];
/** What the list shows, as an address says it. The default is left out. */
export const listAsk = () => ({
  list: state.people ? 'people' : state.view === 'all' ? 'threads' : null, show: state.tfilter === 'unarchived' ? null : state.tfilter,
  kinds: [...state.kinds].sort().join(','), with: state.person, words: state.words.trim(), q: state.peerQ,
});
export const listAddress = (path = location.pathname) => withAsked(path, listAsk());
/** The other way round. What nobody knows is the default. Under People the view below stays as it was. */
export function readList(params) {
  setPeopleTab(params.list === 'people');
  if (params.list !== 'people') setViewName(params.list === 'threads' ? 'all' : 'waiting');
  const show = SHOWS.includes(params.show) ? params.show : 'unarchived';
  if (show !== state.tfilter) setFilter(show);
  clearFilters();
  for (const k of new Set((params.kinds || '').split(','))) if (KINDS.includes(k)) toggleKind(k);
  if (params.with) setPersonFilter(params.with);
  setWords(params.words || '');
  setPeerQuery(params.q || '');
}

/** A direct channel is called after the two in it. */
export const channelName = (handle) => 'You and ' + nameOf(handle);
/** A row's badge is the thread's own team; the groups it was also sent to are listed behind it, each saying which it is. */
export function rowGroups(group, sentTo) {
  const { own, sent } = headGroups(group, sentTo);
  // An older broker does not say the thread's own group: the first it was sent to stands there.
  const [team, behind] = own === undefined ? [sent[0], sent.slice(1)] : [own, sent];
  const listed = (team ? [team, ...behind] : behind).map((name) => ({ name,
    says: name === own ? 'The thread belongs to this group' : 'Sent to the whole group' }));
  return { team: team || null, more: behind.length, listed };
}

const metaOf = (t) => ({ name: givenName(t), topic: (t && t.name) || null, direct: (t && t.direct) || null, part: (t && t.part) || null,
  tstate: t && t.state === 'resolved' ? 'resolved' : 'open', archived: !!(t && t.archived) });
/** The last message of a thread as far as the page knows it; `newest` stands in for one it has not loaded. */
function latestOf(id, newest) {
  const e = state.index.get(id);
  if (e && e.latest) return e.latest;
  const l = state.latest.get(id);
  return l ? { sender: l.sender, firstLine: l.text } : newest;
}
function waitingRows() {
  if (!state.inbox) return [];
  return state.inbox.threads.map((t) => {
    const known = state.index.get(t.threadId);
    const msgs = t.messages || [];
    const last = msgs.reduce((a, m) => Math.max(a, m.createdAt), 0);
    const senders = [...new Set(msgs.map((m) => m.sender))];
    const oldest = msgs.slice().sort((a, b) => a.seq - b.seq)[0];
    const subject = known ? known.first : (oldest ? oldest.firstLine : '');
    const participants = known ? known.participants : [...senders, state.owner].filter(Boolean);
    const newest = msgs.reduce((a, m) => (a && a.seq > m.seq ? a : m), null);
    return Object.assign({
      id: t.threadId,
      subject,
      said: msgs.map((m) => m.firstLine),
      participants,
      count: known ? known.messages : msgs.length,
      lastAt: known ? Math.max(known.lastAt, last) : last,
      kinds: known ? known.kinds : [...new Set(msgs.map((m) => m.kind).filter(Boolean))],
      pending: t.unread,
      preview: lineUnder(givenName(known || t) || subject, latestOf(t.threadId, newest), participants),
      group: (known || t).group,
      groups: (known && known.groups && known.groups.length ? known.groups : state.tgroups.get(t.threadId)) || [],
    }, metaOf(known || t));
  }).sort((a, b) => b.lastAt - a.lastAt);
}
const passes = (r) => {
  const f = state.tfilter;
  return f === 'all' || (f === 'archived' ? r.archived : f === 'unarchived' ? !r.archived : !r.archived && r.tstate === f);
};
/** The typed words in the title, the people and the first lines of what waits or is pinned: all the page knows of it. */
function waitsWith(r) {
  const said = r.message ? [r.message.firstLine, nameOf(r.message.sender)] : r.said || [];
  const text = ['t' + r.id, r.name, r.topic, r.subject, ...r.participants.map(nameOf), ...said].join('\n').toLowerCase();
  return state.words.toLowerCase().split(/\s+/).every((w) => text.includes(w));
}
const rowOf = (t) => Object.assign({ id: t.threadId, subject: t.first, participants: t.participants, count: t.messages,
  lastAt: t.lastAt, kinds: t.kinds, pending: t.pending, preview: lineUnder(givenName(t) || t.first, latestOf(t.threadId), t.participants), hit: t.hit,
  group: t.group, groups: (t.groups && t.groups.length ? t.groups : state.tgroups.get(t.threadId)) || [] }, metaOf(t));
const allRows = () => state.threads.map(rowOf).filter(passes);
export function baseRows() {
  const rows = state.view === 'waiting' ? waitingRows().filter(waitsWith) : allRows();
  return state.person ? rows.filter((r) => r.participants.includes(state.person)) : rows;
}
const ofKind = (r) => !state.kinds.size || r.kinds.some((k) => state.kinds.has(k));
export const currentRows = () => baseRows().filter(ofKind);

export const PINNED = 'pinned';
export const pinsOpen = () => !prefs.shut.has(PINNED);
/** What is pinned, newest pin first: a row for a thread, or for one `message` of it. The words, the person and the kinds narrow them;
    a resolved or archived one stays. */
export function pinnedRows() {
  const listed = new Map(baseRows().map((r) => [r.id, r]));
  return (state.pins || []).map((p) => ({ ...(listed.get(p.threadId) || rowOf(p.thread)), message: p.message || null }))
    .filter((r) => ofKind(r) && (!state.person || r.participants.includes(state.person)) && ((!r.message && listed.has(r.id)) || waitsWith(r)));
}
/** The rows on screen: { pins, rest }. No thread stands in both, and a folded section takes none out of the list. */
export function shownRows() {
  const pins = pinsOpen() ? pinnedRows() : [];
  const up = new Set(pins.filter((r) => !r.message).map((r) => r.id));
  return { pins, rest: currentRows().filter((r) => !up.has(r.id)) };
}
/** Their threads in the order they stand. */
export const threadsShown = () => { const { pins, rest } = shownRows(); return [...pins.filter((r) => !r.message), ...rest]; };
