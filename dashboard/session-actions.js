/* What an owner does to sessions, from their pages and from the sidebar. */
import { session } from './links.js';
import { state } from './state.js';
import { nameOf, peerOf, plural } from './format.js';
import { api } from './api.js';
import { confirmFresh, openMenu, toast } from './windows.js';
import { groupCall, loadStatus } from './store.js';
import { newGroup } from './new-group.js';

const WEEK = 7 * 24 * 3600 * 1000;
export const sessions = () => state.peers.filter((p) => !p.isOwner);
export const live = (p) => p.presence === 'busy' || p.presence === 'idle' || p.presence === 'online';
/** A broker of 0.6.0 sends no archive, no waiting counts and takes no changes to sessions. */
export const oldBroker = () => sessions().length > 0 && sessions()[0].archived === undefined;
export const link = (handle) => session(handle);
export const groupsOf = (handle) => state.groups.filter((g) => g.members.includes(handle));
const words = (list) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]);
export const post = (body) => api('/api/peer', { method: 'POST', body });
/** After a window closed or a row went away, focus never stays on the page's body. */
export const landOn = (node) => {
  if (node && (!document.activeElement || document.activeElement === document.body
    || !document.activeElement.offsetParent)) node.focus({ preventScroll: true });
};
let repaint = () => {};
/** The shown page says how it is painted again: an importer cannot assign it. */
export function setRepaint(fn) { repaint = fn; }
async function changed() {
  try { await loadStatus(); } catch (_) { /* the next refresh says the broker is away */ }
  await repaint();
}
/** Marks the waiting messages handled. Asks first, with the numbers: there is no way back. */
export async function clearWaiting(handles) {
  const waiting = () => handles.map(peerOf).filter((p) => p && p.unread > 0);
  if (!waiting().length) { toast('Nothing is waiting for ' + (handles.length === 1 ? nameOf(handles[0]) : 'them'), 'info'); return; }
  let full = [];
  try {
    const sure = await confirmFresh(async () => {
      await loadStatus();
      full = waiting();
      const confirmLabel = 'Clear messages';
      if (!full.length) return { id: '', confirmLabel, off: true, title: 'Clear waiting messages?', text: 'Nothing is waiting any more.' };
      const n = full.reduce((sum, p) => sum + p.unread, 0);
      const one = full.length === 1;
      const who = one ? nameOf(full[0].handle) : plural(full.length, 'session', 'sessions');
      return {
        id: full.map((p) => p.handle + ':' + p.createdAt).join(),
        title: 'Clear ' + plural(n, 'waiting message', 'waiting messages') + ' for ' + who + '?',
        text: (one ? '' : words(full.map((p) => nameOf(p.handle) + ' (' + p.unread + ')')) + '. ')
          + 'They are marked handled, so ' + (one ? who + ' will not receive them' : 'these sessions will not receive them')
          + '. The messages stay in their threads and other recipients still get them. This cannot be undone.',
        confirmLabel,
      };
    });
    if (!sure) return;
    const res = await post({ action: 'clear', handles: full.map((p) => p.handle) });
    toast('Cleared ' + plural(res.cleared, 'message', 'messages'));
    await changed();
  } catch (e) { toast('Could not clear: ' + e.message, 'err'); }
}
/** True when something was done: what was selected has then been used. */
export async function archive(handles, on = true) {
  try {
    const res = await post({ action: on ? 'archive' : 'unarchive', handles });
    const done = res.handles;
    const running = on ? handles.filter((x) => !done.includes(x) && peerOf(x) && live(peerOf(x))) : [];
    const left = running.length ? ' ' + words(running.map(nameOf)) + (running.length === 1 ? ' is' : ' are') + ' running and stayed.' : '';
    if (done.length) {
      const msg = (on ? 'Archived ' : 'Unarchived ') + (done.length === 1 ? nameOf(done[0]) : plural(done.length, 'session', 'sessions')) + '.' + left;
      toast(msg, null, on ? { label: 'Undo', run: () => archive(done, false) } : null);
    } else toast(left.trim() || 'Nothing changed', 'info');
    await changed();
    return done.length > 0;
  } catch (e) { toast('Could not ' + (on ? 'archive' : 'unarchive') + ': ' + e.message, 'err'); return false; }
}
export function addToGroup(anchor, handles) {
  const open = state.groups.filter((g) => !handles.every((x) => g.members.includes(x)));
  openMenu(anchor, [...open.map((g) => ({ label: g.name, icon: 'users', run: async () => {
    try {
      await groupCall('add', g.name, handles);
      toast('Added ' + (handles.length === 1 ? nameOf(handles[0]) : plural(handles.length, 'session', 'sessions')) + ' to ' + g.name);
      repaint();
    } catch (e) { toast(e.message, 'err'); }
  } })), open.length ? { sep: true } : null, { label: 'New group', icon: 'plus', run: () => newGroup(handles) }].filter(Boolean), { label: 'Add to group' });
}
/** "Clean up" in the sidebar: archive what has been away for a week, and drop names nothing refers to. */
export async function cleanUp() {
  let stale = [];
  try {
    const sure = await confirmFresh(async () => {
      await loadStatus();
      stale = oldBroker() ? [] : sessions().filter((p) => !p.archived && !live(p) && p.lastActivityAgeMs > WEEK).map((p) => p.handle).sort();
      return {
        id: stale.join(),
        title: 'Clean up offline sessions?',
        text: (stale.length ? 'Archive ' + plural(stale.length, 'session', 'sessions')
          + ' offline for more than 7 days. Their groups and messages stay, and each comes back by itself. '
          : 'No session has been offline for more than 7 days. ')
          + 'Names that nothing refers to are removed: no session, message, delivery or group.',
        confirmLabel: 'Clean up',
      };
    });
    if (!sure) return;
    const done = stale.length ? (await post({ action: 'archive', handles: stale })).handles : [];
    const gone = await api('/api/prune', { method: 'POST', body: {} });
    const n = ((Array.isArray(gone) ? gone : gone.removed) || []).length;
    const said = [done.length ? 'Archived ' + plural(done.length, 'session', 'sessions') : '',
      n ? 'removed ' + plural(n, 'unused name', 'unused names') : ''].filter(Boolean).join(', ');
    toast(said || 'Nothing to clean up', null, done.length ? { label: 'Undo', run: () => archive(done, false) } : null);
    await changed();
  } catch (e) { toast('Could not clean up: ' + e.message, 'err'); }
}
