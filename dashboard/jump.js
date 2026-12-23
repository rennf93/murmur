/* Links to threads and messages, and what a send that went on says. */
import { $, el, reduced } from './dom.js';
import { nameOf } from './format.js';
import { api } from './api.js';
import { closePop, copyText, toast } from './windows.js';
import { chatPage, go, page } from './nav.js';

/** It is on screen: in Chat, or lent to the page that shows a conversation. */
export const viewShown = () => page === chatPage || el.view.parentElement !== el.viewPane;
export function openThread(id, o = {}) {
  if (Number.isFinite(id)) go('#/chat/t' + id + (o.msg ? '/m' + o.msg : ''), o);
}
export const WENT_ON = 'That thread was full. This one goes on from it.';
/** Some of a group were not reached. */
export function leftOutNotice(res) {
  const names = (res.fullInbox || []).map(nameOf);
  if (names.length) toast('Not delivered to ' + names.join(', ') + (names.length > 1 ? ': their inboxes are full.' : ': its inbox is full.'), 'info');
}
export const wentOnLink = (id) => toast(WENT_ON, 'info', { label: 'Open', run: () => openThread(id) });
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
