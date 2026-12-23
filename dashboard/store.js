/* The loaders of the shared data and what changes it. What draws it is above: see redraw in state.js. */
import { debounce } from './dom.js';
import { redraw, state } from './state.js';
import { fmtN } from './format.js';
import { api } from './api.js';
import { toast } from './windows.js';

export async function loadStatus() {
  const s = await api('/api/status');
  state.skew = s.now - Date.now();
  state.peers = s.peers;
  state.peerMap = new Map(s.peers.map((p) => [p.handle, p]));
  const owner = s.peers.find((p) => p.isOwner);
  state.owner = owner ? owner.handle : null;
  state.loading.peers = false;
  haveStatus = true;
  gotStatus();
  redraw('people');
  if (state.dock) state.dock.paint();
}
/** Remember what the live feed and the inbox tell us about threads: the latest line and the groups addressed. */
export function noteMessage(m) {
  const cur = state.latest.get(m.threadId);
  if (!cur || m.createdAt >= cur.at) state.latest.set(m.threadId, { sender: m.sender, text: m.firstLine || '', at: m.createdAt });
  if (m.groups && m.groups.length && m.seq === 0) state.tgroups.set(m.threadId, m.groups.slice());
}
export async function loadInbox() {
  state.inbox = await api('/api/inbox');
  state.inbox.threads.forEach((t) => (t.messages || []).forEach(noteMessage));
  redraw('people');
  redraw('list');
  if (state.thread) redraw('head');
}
let groupsAgain = 0;
export async function loadGroups() {
  try { state.groups = await api('/api/groups'); } catch (e) {
    // Send waits for them, so they are asked for until they come.
    if (!state.groupsSeen && e.status !== 401) { clearTimeout(groupsAgain); groupsAgain = setTimeout(() => loadGroups().catch(() => {}), 3000); }
    throw e;
  }
  state.groupsSeen = true;
  redraw('people');
  if (state.thread) redraw('thread-head');
  if (state.dock) state.dock.paint();
}
export async function loadSettings() {
  state.settings = await api('/api/settings');
  return state.settings;
}
/* A broker of 0.6.0 ignores what it does not know. It is told apart by its status: no peer has "unanswered". */
let gotStatus;
export const statusKnown = new Promise((done) => { gotStatus = done; });
let haveStatus = false;
export const oldBroker = () => haveStatus && !state.peers.some((p) => p.unanswered !== undefined);
export function filterQS() {
  let qs = state.tfilter === 'all' ? '' : '&filter=' + state.tfilter;
  if (state.view === 'all') {
    if (state.person) qs += '&participant=' + encodeURIComponent(state.person);
    if (state.kinds.size) qs += '&kinds=' + [...state.kinds].sort().join(',');
  }
  return qs;
}
/** The query the rows in state.threads answer. */
export let listQS = '';
/** After a change of person, kinds or view: the loaded rows stay, filtered here, until the broker's page arrives. */
export function refilter() {
  state.listFailed = false;
  if (filterQS() !== listQS) loadThreads().catch(listError);
  redraw('list');
}
export function listError(e) { toast(e.message, 'err'); state.listFailed = true; state.loading.list = false; redraw('list'); }
const cmpOlder = (a, b) => a.lastAt < b.lastAt || (a.lastAt === b.lastAt && a.threadId < b.threadId);
export const PAGE = 30;
export async function loadThreads() {
  const qs = filterQS();
  const fp = await api('/api/threads?limit=' + PAGE + qs);
  if (qs !== filterQS()) return;
  // An old broker answers every query with the same rows, so what is loaded stays.
  const same = qs === listQS || (oldBroker() && state.threads.length > 0);
  listQS = qs;
  state.listFailed = false;
  let tail = [];
  let more = fp.length === PAGE;
  if (same && fp.length === PAGE) {
    const last = fp[fp.length - 1];
    // A thread that moved up into the fresh first page must not stay in the tail too.
    const fresh = new Set(fp.map((t) => t.threadId));
    tail = state.threads.filter((t) => !fresh.has(t.threadId) && cmpOlder(t, last));
    if (tail.length) more = state.hasMore;
  }
  state.threads = fp.concat(tail);
  state.hasMore = more;
  state.threads.forEach((t) => state.index.set(t.threadId, t));
  state.loading.list = false;
  state.offline = false;
  redraw('list');
}
export async function reloadAll() {
  const results = await Promise.allSettled([loadStatus(), loadThreads(), loadInbox(), loadGroups()]);
  const failed = results.find((r) => r.status === 'rejected');
  if (failed && failed.reason.code === 'broker_down') {
    // What is on screen stays; the sidebar is drawn anyway, so Settings can be opened.
    state.loading.peers = false; redraw('people');
  } else if (failed && failed.reason.status !== 401) {
    state.offline = true; state.loading.list = false; state.loading.peers = false;
    redraw('list'); redraw('people');
  }
}
export const refreshSoon = debounce(() => { Promise.allSettled([loadStatus(), loadThreads(), loadInbox(), loadGroups()]); redraw('page'); }, 500);
export function threadParticipants(t) {
  const known = state.index.get(t.id);
  if (known) return known.participants;
  const set = new Set();
  for (const m of t.messages) { set.add(m.sender); (m.deliveries || []).forEach((d) => set.add(d.recipient)); }
  return [...set];
}
export function threadSubject(t) {
  const known = state.index.get(t.id);
  if (known && known.first) return known.first;
  return t.messages[0] ? t.messages[0].firstLine : 'Thread t' + t.id;
}
export function threadCount(t) {
  const known = state.index.get(t.id);
  return Math.max(known ? known.messages : 0, t.messages.length + t.omitted);
}
export const groupOfThread = (id) => state.groups.find((g) => g.threadId === id) || null;
function applyMeta(id, r) {
  const m = { name: r.name == null ? null : r.name, state: r.state === 'resolved' ? 'resolved' : 'open', stateAt: r.stateAt || null, stateBy: r.stateBy || null, archived: !!r.archived };
  const e = state.index.get(id);
  if (e) Object.assign(e, m);
  if (state.thread && state.thread.id === id) Object.assign(state.thread, m);
}
export async function threadUpdate(id, patch, o = {}) {
  const r = await api('/api/thread-update', { method: 'POST', body: Object.assign({ threadId: id }, patch) });
  applyMeta(id, r);
  if (!o.quiet) { redraw('list'); redraw('thread-head'); }
  return r;
}
/* Waiting on the owner: delivered to them and not yet acknowledged or replied to. 'unknown' is a live message
   whose states are still being read; the owner being a recipient means it is waiting. */
const WAIT_STATES = new Set(['queued', 'sent', 'delivered', 'unknown']);
export const isWaiting = (m) => !!state.owner && (m.deliveries || []).some((d) => d.recipient === state.owner && WAIT_STATES.has(d.state));
export function threadWaitingIds(t) {
  const ids = new Set(t.messages.filter(isWaiting).map((m) => m.id));
  const e = state.inbox && state.inbox.threads.find((x) => x.threadId === t.id);
  if (e) (e.messages || []).forEach((m) => ids.add(m.id));
  return [...ids];
}
/** Ack message ids for the owner, patch what is on screen, refresh the queue. Returns how many were marked. */
export async function markDone(ids, opts = {}) {
  if (!ids.length) return 0;
  const res = await api('/api/ack', { method: 'POST', body: { ids } });
  const acked = res && res.acknowledged ? res.acknowledged : [];
  const n = acked.length;
  // The bus only acknowledges deliveries it has handed over (sent or delivered); say so rather than claim success.
  // After a reply the delivery is already 'replied', so that path accepts an empty result.
  if (!n && !opts.lenient) throw new Error('The bus did not mark these done. They may still be queued.');
  if (n && !opts.quiet) toast('Marked ' + fmtN(n) + ' done');
  const done = new Set(acked);
  if (state.thread) {
    for (const m of state.thread.messages) {
      if (!done.has(m.id)) continue;
      (m.deliveries || []).forEach((d) => { if (d.recipient === state.owner && WAIT_STATES.has(d.state)) d.state = 'acknowledged'; });
      redraw('foot', m);
    }
  }
  await loadInbox().catch(() => {});
  refreshSoon();
  return n;
}
/* groups */
export async function groupCall(action, name, members, more) {
  // A broker of 0.6.0 ignores the members of a create, so they are added right after.
  let r = await api('/api/groups', { method: 'POST', body: Object.assign({ action, name }, action !== 'create' && members ? { members } : {}, more) });
  if (action === 'create' && members && members.length) r = await api('/api/groups', { method: 'POST', body: { action: 'add', name, members } });
  await loadGroups();
  return r;
}
