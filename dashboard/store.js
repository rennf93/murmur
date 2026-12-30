/* The loaders of the shared data and what changes it. What draws it is above: see redraw in state.js. */
import { debounce } from './dom.js';
import { atMostEvery } from './pace.js';
import { redraw, state } from './state.js';
import { fmtN } from './format.js';
import { api, brokerAway } from './api.js';
import { toast } from './windows.js';
import { titleFacts } from './thread-name.js';

export async function loadStatus() {
  const s = await api('/api/status');
  state.skew = s.now - Date.now();
  state.peers = s.peers;
  state.tags = !!s.tags;
  state.peerMap = new Map(s.peers.map((p) => [p.handle, p]));
  const owner = s.peers.find((p) => p.isOwner);
  const was = state.owner;
  state.owner = owner ? owner.handle : null;
  state.loading.peers = false;
  haveStatus = true;
  gotStatus();
  redraw('people');
  if (state.dock) state.dock.paint();
  if (was && state.owner && was !== state.owner) ownerRenamed(was, state.owner);
}
/* The owner renamed themself, here or in another tab: what is loaded still carries the old handle. */
function ownerRenamed(from, to) {
  for (const last of state.latest.values()) if (last.sender === from) last.sender = to;
  if (state.person === from) state.person = to;
  redraw('renamed', from, to);
  refreshSoon();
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
  redraw('inbox');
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
/** What the owner pinned, newest first. */
const takePins = ({ pins }) => { state.pins = pins; redraw('pins'); };
export async function loadPins() { takePins(await api('/api/pins')); }
/** what: { threadId } or { messageId }. The answer holds every pin, so the page shows it at once. */
export async function pinCall(what, on) { takePins(await api('/api/pin', { method: 'POST', body: { ...what, on } })); }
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
    const text = state.words.trim();
    if (text) qs += '&' + new URLSearchParams({ text, words: text });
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
/* The sessions and groups a document's start asks for. The page's first load takes them instead of asking twice. Only
   the start's: a later request may have been sent before a write. */
let started;
export function takeStart() {
  const first = started;
  started = null;
  return first;
}
export async function reloadAll() {
  const status = loadStatus();
  const threads = loadThreads();
  const inbox = loadInbox();
  const groups = loadGroups();
  // Not one of those that say whether the broker is there: one from before pins refuses it.
  // And after the thread the page opens with: a browser sends six at a time, and the seventh waits for a slow one.
  if (asks.includes('pins')) setTimeout(() => loadPins().catch(() => {}));
  healthSoon();
  if (started === undefined) {
    started = Promise.all([status, groups]);
    started.catch(() => {}); // whoever takes it handles it
  }
  const results = await Promise.allSettled([status, threads, inbox, groups]);
  const failed = results.find((r) => r.status === 'rejected');
  if (failed && brokerAway(failed.reason)) {
    // What is on screen stays; the sidebar is drawn anyway, so Settings can be opened.
    state.loading.peers = false; redraw('people');
  } else if (failed && failed.reason.status !== 401) {
    state.offline = true; state.loading.list = false; state.loading.peers = false;
    redraw('list'); redraw('people');
  }
}
const LOADERS = { status: loadStatus, threads: loadThreads, inbox: loadInbox, groups: loadGroups, pins: loadPins };
function round(asks = Object.keys(LOADERS)) {
  Promise.allSettled(asks.map((a) => LOADERS[a]()));
  healthSoon();
  redraw('page');
}
export const refreshSoon = debounce(() => round(), 500);
/* What the stream calls for each message. A page may give start() `every`, how often it wants a round under traffic,
   and `asks`, what it shows. Without them it is refreshSoon, which everything the owner does calls on every page. */
export let streamRound = refreshSoon;
let every = 0;
let asks = Object.keys(LOADERS);
let roundAt = 0;
export function setRound(page) {
  if (!page.every) return;
  every = page.every;
  asks = page.asks || asks;
  streamRound = atMostEvery(every, () => { roundAt = Date.now(); round(asks); });
}
export const roundRanLately = () => Date.now() - roundAt < every;
/** Loads those of `parts` that this page's rounds leave out, for what is about to show them. null: none is left out. */
export function loadUnasked(parts) {
  const out = parts.filter((p) => !asks.includes(p));
  return out.length ? Promise.allSettled(out.map((p) => LOADERS[p]())) : null;
}
/** Who left a thread or was removed from it: nothing there reaches them. */
export const outOf = (t) => (t.left || []).map((x) => x.handle);
export function threadParticipants(t) {
  const known = state.index.get(t.id);
  if (known) return known.participants;
  const set = new Set();
  for (const m of t.messages) { set.add(m.sender); if (!m.everyone) (m.deliveries || []).forEach((d) => set.add(d.recipient)); }
  outOf(t).forEach((x) => set.delete(x));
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
  const m = { name: r.name == null ? null : r.name, state: r.state === 'resolved' ? 'resolved' : 'open', stateAt: r.stateAt || null, stateBy: r.stateBy || null,
    archived: !!r.archived, purpose: r.purpose || null, note: r.note || null };
  Object.assign(m, titleFacts(r));
  if (r.group !== undefined) Object.assign(m, { group: r.group, parent: r.parent });
  const e = state.index.get(id);
  if (e) Object.assign(e, m);
  if (!state.thread || state.thread.id !== id) return;
  // The list says who is in the thread, and its next round is a moment away.
  if (e) e.participants = [...new Set([...e.participants, ...outOf(state.thread)])].filter((x) => !outOf(r).includes(x)).sort();
  Object.assign(state.thread, m, { left: r.left });
}
export async function threadUpdate(id, patch, o = {}) {
  const r = await api('/api/thread-update', { method: 'POST', body: Object.assign({ threadId: id }, patch) });
  applyMeta(id, r);
  if (!o.quiet) { redraw('list'); redraw('thread-head'); }
  return r;
}
/** The owner's unanswered messages, oldest first. */
export const owed = () => (state.inbox ? state.inbox.threads : [])
  .flatMap((t) => t.messages.map((m) => Object.assign({ threadId: t.threadId }, m))).sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
/** The first of `list` that comes after `at`, and after the last the first again; `at`: the one that is open, or null. */
export const nextWaiting = (list, at) => list.find((m) => at && (m.createdAt - at.createdAt || m.id - at.id) > 0) ?? list[0] ?? null;
/* Waiting on the owner: delivered to them and not yet acknowledged or replied to. 'unknown' is a live message
   whose states are still being read; the owner being a recipient means it is waiting. */
const WAIT_STATES = new Set(['queued', 'sent', 'delivered', 'unknown']);
export const isWaiting = (m) => !!state.owner && (m.deliveries || []).some((d) => d.recipient === state.owner && WAIT_STATES.has(d.state));
/** What of a thread is on screen: the rows of its column and the open conversation. */
const loadedOf = (t) => [...t.messages, ...(t.conv?.messages || [])];
export function threadWaitingIds(t) {
  const ids = new Set(loadedOf(t).filter(isWaiting).map((m) => m.id));
  const e = state.inbox && state.inbox.threads.find((x) => x.threadId === t.id);
  if (e) (e.messages || []).forEach((m) => ids.add(m.id));
  return [...ids];
}
/** What of the owner's was answered without a box waits no more, also before the next load says so. */
export function answered(id) {
  for (const m of state.thread ? loadedOf(state.thread) : []) {
    if (m.id !== id) continue;
    for (const d of m.deliveries || []) if (d.recipient === state.owner) d.state = 'replied';
    redraw('foot', m);
  }
}
/** Ack message ids for the owner, patch what is on screen, refresh the queue. Returns how many were marked. */
export async function markDone(ids, opts = {}) {
  if (!ids.length) return 0;
  redraw('settled', ids);
  const res = await api('/api/ack', { method: 'POST', body: { ids } });
  const acked = res && res.acknowledged ? res.acknowledged : [];
  const n = acked.length;
  // The bus only acknowledges deliveries it has handed over (sent or delivered); say so rather than claim success.
  // After a reply the delivery is already 'replied', so that path accepts an empty result.
  if (!n && !opts.lenient) throw new Error('The bus did not mark these done. They may still be queued.');
  if (n && !opts.quiet) toast('Marked ' + fmtN(n) + ' done');
  const done = new Set(acked);
  if (state.thread) {
    for (const m of loadedOf(state.thread)) {
      if (!done.has(m.id)) continue;
      (m.deliveries || []).forEach((d) => { if (d.recipient === state.owner && WAIT_STATES.has(d.state)) d.state = 'acknowledged'; });
      redraw('foot', m);
    }
  }
  await loadInbox().catch(() => {});
  // Its row may still say that a reply waits.
  redraw('thread');
  refreshSoon();
  return n;
}
/* The health answer: one loader for the rail's count and the pages that show it. The broker needs up to 60 ms for
   it, so: once when a document starts, then at most every 5 seconds while something arrives, never while hidden. */
const HEALTH_EVERY = 5000;
let healthAt = 0;
let healthTimer = 0;
async function loadHealth() {
  healthTimer = 0;
  if (document.hidden) return;
  healthAt = Date.now();
  try {
    state.health = await api('/api/health');
    state.healthError = null;
  } catch (e) { state.healthError = e; }
  redraw('health');
}
export function healthSoon() {
  if (!healthTimer && !document.hidden) healthTimer = setTimeout(loadHealth, Math.max(0, healthAt + HEALTH_EVERY - Date.now()));
}
/** What the rail counts: the broker away, a broker of another version, each thing close to a limit. An older broker: nothing. */
export function problems() {
  const a = state.health;
  if (state.healthError && brokerAway(state.healthError)) return 1;
  if (!a || a.version === null) return 0;
  return Number(a.version !== a.dashboard) + a.near.sessions.length;
}
/* groups */
export async function groupCall(action, name, members, more) {
  // A broker of 0.6.0 ignores the members of a create, so they are added right after.
  let r = await api('/api/groups', { method: 'POST', body: Object.assign({ action, name }, action !== 'create' && members ? { members } : {}, more) });
  if (action === 'create' && members && members.length) r = await api('/api/groups', { method: 'POST', body: { action: 'add', name, members } });
  await loadGroups();
  return r;
}

/* What happens above changes the shared data here. None of these draws. */
export function selectThread(id) { state.sel = id; }
export function setShown(hash) { state.shown = hash; }
export function openingThread(id, hash) {
  state.sel = id;
  state.shown = hash;
  state.thread = null; // no key acts on a thread that is not on screen
}
export function setThread(t) { state.thread = t; }
export function dropThread() { state.sel = null; state.thread = null; state.shown = null; state.dock = null; }
export function setDock(d) { state.dock = d; }
export function setFocusBox(id) { state.focusBox = id; }
export function setPane(p) { state.pane = p; }
export function setViewName(v) { state.view = v; }
export function setPeopleTab(on) { state.people = on; }
export function setPersonFilter(handle) { state.person = handle; }
export function toggleKind(k) { if (state.kinds.has(k)) state.kinds.delete(k); else state.kinds.add(k); }
export function setWords(q) { state.words = q; }
export function clearFilters() { state.person = null; state.kinds.clear(); state.words = ''; }
export function setFilter(v) { state.tfilter = v; state.threads = []; state.hasMore = false; state.loading.list = true; }
export function addOlder(rows, more) {
  for (const t of rows) { state.threads.push(t); state.index.set(t.threadId, t); }
  state.hasMore = more;
}
export function pickThreads(ids) { for (const id of ids) state.picked.add(id); }
export function unpickThread(id) { state.picked.delete(id); }
export function clearPicked() { state.picked.clear(); }
export function setPeerQuery(q) { state.peerQ = q; }
export function setOfflineOpen(on) { state.offlineOpen = on; }
export function setStale(on) { state.stale = on; }
export function setThemeDark(on) { state.themeDark = on; }
/** The settings as the broker saved them, and the owner's own row until the next status. */
export function setProfile(st) {
  state.settings = st;
  const me = state.peerMap.get(state.owner);
  if (me) { me.display = st.display || null; me.role = st.role || null; }
}
/* The open thread. It is passed in: after an await it may no longer be state.thread. */
export function addEarlier(t, fresh, more) {
  t.messages = fresh.concat(t.messages).sort((a, b) => a.seq - b.seq);
  t.topSeq = t.messages[0].seq;
  t.moreRoots = fresh.length ? more : 0;
}
/** The rows the broker sent, newest first, as the column holds them. */
export function rootsState(data, mode) {
  const messages = (data.roots || []).slice().reverse();
  return { messages, latestSeq: data.latestSeq, upTo: data.latestSeq, moreRoots: data.moreRoots || 0, mode, topSeq: messages.length ? messages[0].seq : 0,
    // Every message of this part that has no row of its own.
    omitted: Math.max(0, data.latestSeq + 1 - messages.length) };
}
export function showLatest(t, data) { Object.assign(t, rootsState(data, 'latest')); }
export function appendMessage(t, m) {
  t.messages.push(m);
  t.messages.sort((a, b) => a.seq - b.seq);
  t.latestSeq = Math.max(t.latestSeq, m.seq);
}
export function patchMessage(m, patch) { Object.assign(m, patch); }
export function setConversation(t, conv) { t.conv = conv; }
export function resolveThread(t, m) { t.state = 'resolved'; t.stateBy = m.sender; t.stateAt = m.createdAt; }
export function reopenThread(t) { t.state = 'open'; t.archived = false; }
export function setChainEnd(t, end) { t.chainEnd = end; }
export function setContinuedBy(t, id) { t.continuedBy = id; }
export function setThreadInfo(t, info) { t.info = info; }
export function renameHandle(t, from, to) {
  const swap = (h) => (h === from ? to : h);
  for (const m of loadedOf(t)) {
    m.sender = swap(m.sender);
    for (const d of m.deliveries || []) d.recipient = swap(d.recipient);
    if (m.repliers) Object.assign(m, { repliers: m.repliers.map(swap), waitsFor: m.waitsFor.map(swap) });
  }
}
export function setDeliveries(m, list) { m.deliveries = list; }
export function setBody(m, body) { m.body = body; }
