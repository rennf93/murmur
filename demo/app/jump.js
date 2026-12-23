/* Links to threads and messages, and what a send that went on says. */
import { $, el, reduced } from './dom.js';
import { nameOf } from './format.js';
import { api } from './api.js';
import { closePop, copyText, moved, toast } from './windows.js';
import { redraw } from './state.js';
import { hand } from './handover.js';
import { keepAt, setReturning } from './nav.js';
import { chat, groups, health, overview, sessions, settings, thread, usage, visit, where } from './links.js';

/** It is on screen: in Chat, or lent to the page that shows a conversation. */
export const viewShown = () => where().page === 'chat' || el.view.parentElement !== el.viewPane;
const LAST_CHAT = 'murmur-chat';
/** The chat address the reader left, for the way back to it. */
export function lastChat() {
  try { return sessionStorage.getItem(LAST_CHAT) || chat(); } catch (_) { return chat(); }
}
export function keepChat() {
  try { sessionStorage.setItem(LAST_CHAT, location.pathname); } catch (_) { /* private mode */ }
}
/** A chat address: Chat swaps the thread beside the list, any other page goes there. */
export function chatTo(address, o = {}) {
  if (where().page !== 'chat') { visit(address, o); return; }
  if (address !== location.pathname) {
    if (!o.replace) moved();
    keepAt();
    setReturning(false);
    history[o.replace ? 'replaceState' : 'pushState'](o.replace ? history.state : { list: !where().args.length }, '', address);
  }
  redraw('address');
}
export function openThread(id, o = {}) {
  if (Number.isFinite(id)) chatTo(thread(id, o.msg), o);
}
/** Waiting on you, or all threads: the list is in Chat. */
export function goView(v) {
  if (where().page === 'chat') { redraw('view', v); return; }
  hand({ view: v });
  visit(chat());
}
export const PLACES = [
  { label: 'Overview', icon: 'home', key: 'o', at: overview },
  { label: 'Chat', icon: 'message', key: 'c', at: lastChat },
  { label: 'Groups', icon: 'users', key: 'r', at: groups },
  { label: 'Sessions', icon: 'screen', key: 's', at: sessions },
  { label: 'Usage', icon: 'chart', key: 'u', at: usage },
  { label: 'Health', icon: 'pulse', key: 'h', at: health },
  { label: 'Settings', icon: 'gear', key: null, at: settings },
];
export const goPlace = (p) => (p.key === 'c' ? chatTo(p.at()) : visit(p.at()));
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
export function openRef(r) { closePop(false); if (isMsgRef(r)) openMessage(Number(r.slice(1))); else copyText(r, r); }
/** A message wherever it is: here, or in the thread the broker names. */
export async function openMessage(id) {
  if ($('#m-' + id, el.view) && viewShown()) { scrollToMsg(id, true); return; }
  try { const r = await api('/api/thread?messageId=' + id); openThread(r.threadId, { msg: id }); } catch (e) {
    toast(e.code === 'unknown_message' ? 'm' + id + ' does not exist.' : e.message, e.code === 'unknown_message' ? 'info' : 'err');
  }
}
export function scrollToMsg(id, flash, at) {
  const c = $('#m-' + id, el.view);
  if (!c) { toast('m' + id + ' is not in this window of the thread.', 'info'); return; }
  c.scrollIntoView({ block: 'center', behavior: at || (reduced ? 'auto' : 'smooth') });
  if (flash) { c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1300); }
}
