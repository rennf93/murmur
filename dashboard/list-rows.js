/* The rows the thread list shows, from the shared data, and what an address says about which. */
import { state } from './state.js';
import { KINDS, nameOf } from './format.js';
import { withAsked } from './links.js';
import { clearFilters, setFilter, setPeerQuery, setPeopleTab, setPersonFilter, setViewName, toggleKind } from './store.js';

const SHOWS = ['open', 'resolved', 'archived', 'all'];
/** What the list shows, as an address says it. The default is left out. */
export const listAsk = () => ({
  list: state.people ? 'people' : state.view === 'all' ? 'threads' : null, show: state.tfilter === 'unarchived' ? null : state.tfilter,
  kinds: [...state.kinds].sort().join(','), with: state.person, q: state.peerQ,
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
  setPeerQuery(params.q || '');
}

const metaOf = (t) => ({ name: (t && t.name) || null, tstate: t && t.state === 'resolved' ? 'resolved' : 'open', archived: !!(t && t.archived) });
function previewOf(id, count) {
  const e = state.index.get(id);
  const l = e && e.latest ? { sender: e.latest.sender, text: e.latest.firstLine } : state.latest.get(id);
  // The title of a named thread does not say what its one message is about.
  return l && (count > 1 || (e && e.name)) && l.text ? nameOf(l.sender) + ': ' + l.text : '';
}
function waitingRows() {
  if (!state.inbox) return [];
  return state.inbox.threads.map((t) => {
    const known = state.index.get(t.threadId);
    const msgs = t.messages || [];
    const last = msgs.reduce((a, m) => Math.max(a, m.createdAt), 0);
    const senders = [...new Set(msgs.map((m) => m.sender))];
    const oldest = msgs.slice().sort((a, b) => a.seq - b.seq)[0];
    const count = known ? known.messages : msgs.length;
    return Object.assign({
      id: t.threadId,
      subject: known ? known.first : (oldest ? oldest.firstLine : ''),
      participants: known ? known.participants : senders,
      count,
      lastAt: known ? Math.max(known.lastAt, last) : last,
      kinds: known ? known.kinds : [...new Set(msgs.map((m) => m.kind).filter(Boolean))],
      pending: t.unread,
      preview: previewOf(t.threadId, count),
      groups: (known && known.groups && known.groups.length ? known.groups : state.tgroups.get(t.threadId)) || [],
    }, metaOf(known));
  }).sort((a, b) => b.lastAt - a.lastAt);
}
const passes = (r) => {
  const f = state.tfilter;
  return f === 'all' || (f === 'archived' ? r.archived : f === 'unarchived' ? !r.archived : !r.archived && r.tstate === f);
};
const allRows = () => state.threads.map((t) => Object.assign({ id: t.threadId, subject: t.first, participants: t.participants, count: t.messages,
  lastAt: t.lastAt, kinds: t.kinds, pending: t.pending, preview: previewOf(t.threadId, t.messages),
  groups: (t.groups && t.groups.length ? t.groups : state.tgroups.get(t.threadId)) || [] }, metaOf(t))).filter(passes);
export function baseRows() {
  const rows = state.view === 'waiting' ? waitingRows() : allRows();
  return state.person ? rows.filter((r) => r.participants.includes(state.person)) : rows;
}
export function currentRows() {
  const rows = baseRows();
  return state.kinds.size ? rows.filter((r) => r.kinds.some((k) => state.kinds.has(k))) : rows;
}
