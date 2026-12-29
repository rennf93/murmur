/* Links to threads and messages, and what a send that went on says. */
import { $, el, reduced } from './dom.js';
import { nameOf } from './format.js';
import { api } from './api.js';
import { closePop, copyText, moved, toast } from './windows.js';
import { redraw } from './state.js';
import { hand } from './handover.js';
import { keepAt, setReturning } from './nav.js';
import { chat, groups, health, map, overview, search, sessions, settings, thread, usage, visit, where, withAsked } from './links.js';
import { listAddress } from './list-rows.js';
import { GO } from './keymap.js';

/** It is on screen: in Chat, or lent to the page that shows a conversation. */
export const viewShown = () => where().page === 'chat' || el.view.parentElement !== el.viewPane;
const LAST_CHAT = 'murmur-chat';
/** The chat address the reader left, for the way back to it. */
export function lastChat() {
  try { return sessionStorage.getItem(LAST_CHAT) || chat(); } catch (_) { return chat(); }
}
export function keepChat(address = location.pathname + location.search) {
  try { sessionStorage.setItem(LAST_CHAT, address); } catch (_) { /* private mode */ }
}
/** A chat address: Chat swaps the thread beside the list, any other page goes there. */
export function chatTo(address, o = {}) {
  if (where().page !== 'chat') { visit(address, o); return; }
  const path = address.split('?')[0];
  // The same thread with another filter is not another thread: the list's query stays beside whatever is open.
  if (path !== location.pathname) {
    if (!o.replace) moved();
    keepAt();
    setReturning(false);
    const step = { list: !where().args.length, ...(o.conv ? { conv: true } : {}) };
    history[o.replace ? 'replaceState' : 'pushState'](o.replace ? history.state : step, '', listAddress(path));
  }
  redraw('address');
}
export function openThread(id, o = {}) {
  if (Number.isFinite(id)) chatTo(thread(id, o.msg), o);
}
/** Waiting on you, or all threads: the list is in Chat. */
export function goView(v) {
  if (where().page === 'chat') { redraw('view', v); return; }
  visit(toList({ list: v === 'all' ? 'threads' : null }));
}
/** The address of a list another page sends the reader to. Kept too: a bare address brings back the kept list. */
export function toList(params) {
  const to = withAsked(chat(), params);
  keepChat(to);
  hand({ showList: true });
  return to;
}
export const PLACES = [
  { label: 'Overview', icon: 'home', key: GO.overview, at: overview },
  { label: 'Map', icon: 'map', key: GO.map, at: () => map() },
  { label: 'Search', icon: 'search', key: GO.search, at: () => search() },
  { label: 'Chat', icon: 'message', key: GO.chat, at: lastChat },
  { label: 'Groups', icon: 'users', key: GO.groups, at: groups },
  { label: 'Sessions', icon: 'screen', key: GO.sessions, at: sessions },
  { label: 'Usage', icon: 'chart', key: GO.usage, at: usage },
  { label: 'Health', icon: 'pulse', key: GO.health, at: health },
  { label: 'Settings', icon: 'gear', key: null, at: settings },
];
export const goPlace = (p) => (p.key === GO.chat ? chatTo(p.at()) : visit(p.at()));
export const WENT_ON = 'That thread was full. This one goes on from it.';
/** Some of a group were not reached: what to say, or nothing. */
export function leftOut(res) {
  const names = (res.fullInbox || []).map(nameOf);
  return names.length ? 'Not delivered to ' + names.join(', ') + (names.length > 1 ? ': their inboxes are full.' : ': its inbox is full.') : '';
}
export function leftOutNotice(res) {
  const say = leftOut(res);
  if (say) toast(say, 'info');
}
export const wentOnLink = (id) => toast(WENT_ON, 'info', { label: 'Open', href: thread(id) });
export const isMsgRef = (r) => /^m\d+$/.test(r);
/** What a press on a reference chip does. */
export const refTip = (r) => (isMsgRef(r) ? 'Open message ' : 'Copy ') + r;
export function openRef(r) { closePop(false); if (isMsgRef(r)) openMessage(Number(r.slice(1))); else copyText(r, r); }
/** A message wherever it is: here, or in the thread the broker names. */
export async function openMessage(id) {
  if (nodeOf(id) && viewShown()) { scrollToMsg(id, true); return; }
  try { const r = await api('/api/thread?messageId=' + id); openThread(r.threadId, { msg: id }); } catch (e) {
    toast(e.code === 'unknown_message' ? 'm' + id + ' does not exist.' : e.message, e.code === 'unknown_message' ? 'info' : 'err');
  }
}
/** The session's channel where it has one, else a message to it, which starts the channel. */
export async function openDirect(handle, compose) {
  // shortcut: looks in the 200 newest threads of the session; an older channel gets the message window, which writes into it all the same.
  const found = await api('/api/threads?limit=200&participant=' + encodeURIComponent(handle)).catch(() => null);
  const channel = found?.find((x) => x.direct === handle);
  if (channel) openThread(channel.threadId); else compose({ to: [handle] });
}
/** Its place in the open conversation, else its row. */
const nodeOf = (id) => $('#c-' + id, el.view) || $('#m-' + id, el.view);
export function scrollToMsg(id, flash, at) {
  const c = nodeOf(id);
  if (!c) { toast('m' + id + ' is not in this window of the thread.', 'info'); return; }
  c.scrollIntoView({ block: 'center', behavior: at || (reduced ? 'auto' : 'smooth') });
  if (flash) { c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1300); }
}
