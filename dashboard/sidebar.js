/* The people and groups: a tab of the thread list, and the line under all three. */
import { $, el, h, icon, rolls, skPeer } from './dom.js';
import { onRedraw, state } from './state.js';
import { clientName, fmtN, folderOf, fullName, isLive, machineOf, peerSince, plural, presWord, timeEl } from './format.js';
import { openKeys, openMenu } from './windows.js';
import { openThread } from './jump.js';
import { openComposer } from './compose.js';
import { KEY, withKey } from './keymap.js';
import { group, groups, session, sessions, visit } from './links.js';
import { hand } from './handover.js';
import { avatar } from './people.js';
import { goWaiting, showPeople } from './threads.js';
import { cleanUp } from './session-actions.js';
import { setOfflineOpen } from './store.js';
import { none } from './rows.js';

function peerRow(p) {
  const row = peerLine(p);
  if (p.isOwner) return row;
  return h('div', { class: 'peer-wrap' }, row,
    h('button', { type: 'button', class: 'icon-btn sm peer-more', 'aria-label': 'Actions for ' + (p.display || p.handle), 'aria-haspopup': 'menu',
      'aria-expanded': 'false', onclick: (e) => openMenu(e.currentTarget, [
        // The first message to it opens the channel.
        { label: 'Direct channel', icon: 'message', run: () => (p.channel ? openThread(p.channel) : openComposer({ to: [p.handle] })) },
        { label: 'Session page', icon: 'arrow', href: session(p.handle) },
      ], { align: 'end', label: 'Actions for ' + p.handle }) }, icon('dots', 's')));
}
function peerLine(p) {
  const you = p.isOwner;
  const unread = you && state.inbox ? state.inbox.unreadTotal : (p.unanswered ?? p.unread);
  const since = peerSince(p);
  const place = [folderOf(p.cwd), machineOf(p.machine)].filter(Boolean).join(' \u00b7 ');
  const full = (you ? 'You (' + p.handle + ')' : fullName(p.handle)) + (p.cwd ? '\n' + p.cwd : '')
    + (p.machine ? '\n' + p.machine : '');
  const subTxt = you ? (p.display || 'Owner') : (place || clientName(p.client) || presWord(p));
  const tip = you ? plural(unread, 'message', 'messages') + ' waiting on you' : plural(unread, 'message', 'messages') + ' they have not answered';
  // "You" changes the view and has no address of its own: a button.
  return h(you ? 'button' : 'a', { href: you ? null : session(p.handle), type: you ? 'button' : null,
    class: 'peer' + (isLive(p) ? '' : ' off') + (!you && state.person === p.handle ? ' on' : ''),
    tip: full, 'data-handle': p.handle, onclick: you ? () => { goWaiting(); el.segWaiting.focus(); } : null },
    avatar(p.handle, '', p.presence),
    h('span', { class: 'peer-text' },
      h('span', { class: 'peer-l' }, h('span', { class: 'peer-name', text: you ? 'You' : (p.display || p.handle) }),
        !you && since != null ? timeEl(since, 'peer-time', true) : null),
      h('span', { class: 'peer-l' }, h('span', { class: 'peer-sub', text: subTxt }),
        unread > 0 ? rolls(h('span', { class: 'count num' + (you ? ' you' : ''), tip }, fmtN(unread),
          h('span', { class: 'sr-only', text: you ? ' waiting on you' : ' unanswered' })), 'peer:' + p.handle) : null)),
    h('span', { class: 'sr-only', text: you ? '' : presWord(p) }));
}
function groupRow(g) {
  const n = g.members.length;
  return h('div', { class: 'peer-wrap' },
    h('a', { href: group(g.name), class: 'peer grp', tip: 'Open ' + g.name + ': its threads and members', 'data-group': g.name },
      h('span', { class: 'av gi', 'aria-hidden': 'true' }, icon('users', 's')),
      h('span', { class: 'peer-text' },
        h('span', { class: 'peer-l' }, h('span', { class: 'peer-name', text: g.name })),
        h('span', { class: 'peer-l' }, h('span', { class: 'peer-sub num', text: plural(n, 'member', 'members') }),
          h('span', { class: 'stack mini', 'aria-hidden': 'true' }, g.members.slice(0, 3).map((x) => avatar(x)))))),
    h('a', { href: group(g.name, 'members'), class: 'icon-btn sm peer-more', 'aria-label': 'Members of ' + g.name },
      icon('dots', 's')));
}
let offlineAnim = false;
function paintSideFoot() {
  const live = state.peers.filter(isLive).length;
  const busy = state.peers.filter((p) => p.presence === 'busy').length;
  const footKeep = el.sideFoot.contains(document.activeElement) ? document.activeElement.id : null;
  el.sideFoot.replaceChildren(
    h('button', { type: 'button', class: 'foot-btn', id: 'foot-people', tip: 'Show people', onclick: showPeople },
      h('span', null, h('b', { class: 'num', text: fmtN(live) }), ' live, ', h('b', { class: 'num', text: fmtN(busy) }), ' working')),
    h('button', { type: 'button', class: 'foot-btn', id: 'foot-keys', tip: withKey('Every keyboard shortcut', KEY.help), onclick: openKeys },
      icon('keyboard', 'xs'), h('span', { text: 'Shortcuts' })));
  if (footKeep) document.getElementById(footKeep)?.focus({ preventScroll: true });
}
export function renderPeers() {
  const host = el.people;
  if (state.loading.peers) { host.replaceChildren(skPeer(), skPeer(), skPeer(), skPeer(), skPeer()); return; }
  const q = state.peerQ.trim().toLowerCase();
  const match = (p) => !q || (p.handle + ' ' + (p.display || '') + ' ' + (p.role || '') + ' ' + (p.client || '') + ' ' + clientName(p.client)).toLowerCase()
    .includes(q);
  const ps = state.peers.filter(match);
  const gs = state.groups.filter((g) => !q || g.name.toLowerCase().includes(q));
  const byActivity = (a, b) => (a.lastActivityAgeMs ?? Infinity) - (b.lastActivityAgeMs ?? Infinity) || a.handle.localeCompare(b.handle);
  const owner = ps.find((p) => p.isOwner);
  const rest = ps.filter((p) => !p.isOwner && !p.archived);
  const archived = state.peers.filter((p) => p.archived).length;
  const working = rest.filter((p) => p.presence === 'busy').sort(byActivity);
  const waiting = rest.filter((p) => p.presence === 'idle' || p.presence === 'online').sort(byActivity);
  const off = rest.filter((p) => !isLive(p)).sort(byActivity);
  const group = (label, list) => (list.length ? h('div', { class: 'group', role: 'group', 'aria-label': label },
    h('div', { class: 'group-label' }, label, h('span', { class: 'num', tip: 'Sessions listed here', text: fmtN(list.length) })), list.map(peerRow)) : null);
  const offOpen = state.offlineOpen || (q && off.length > 0);
  const cleanBtn = () => h('button', { type: 'button', class: 'text-btn', id: 'cleanup-btn', tip: 'Archive what has been away, remove unused names',
    onclick: cleanUp, text: 'Clean up' });
  const parts = [
    owner ? h('div', { class: 'group', role: 'group', 'aria-label': 'You' }, peerRow(owner)) : null,
    group('Working', working),
    group('Stopped', waiting.filter((p) => p.stopped)),
    group('Idle', waiting.filter((p) => !p.stopped)),
    // A search that finds nobody and no group says so once, below.
    q && !ps.length && !gs.length ? null : h('div', { class: 'group', role: 'group', 'aria-label': 'Groups' },
      h('div', { class: 'group-label' }, 'Groups', h('span', { class: 'num', tip: 'Groups listed here', text: fmtN(gs.length) }),
        h('button', { type: 'button', class: 'mini-btn', id: 'new-group-btn', 'aria-label': 'New group', tip: 'New group', 'aria-haspopup': 'dialog',
          onclick: () => { hand({ newGroup: true }); visit(groups()); } }, icon('plus', 'xs'))),
      gs.length ? gs.map(groupRow) : none(q ? 'No group matches.' : 'No groups yet. Make one to message several people at once.')),
    off.length ? h('div', { class: 'group' },
      h('div', { class: 'disclose-row' },
        h('button', { type: 'button', class: 'disclose', 'aria-expanded': String(!!offOpen), 'aria-controls': 'offline-list',
          tip: 'Show or hide sessions that are away', onclick: () => {
          setOfflineOpen(!state.offlineOpen);
          offlineAnim = true;
          renderPeers();
        } },
          icon('right', 'xs'), 'Offline (' + fmtN(off.length) + ')'),
        cleanBtn()),
      h('div', { id: 'offline-list', class: offlineAnim ? 'fade-in' : null, hidden: !offOpen }, offOpen ? off.map(peerRow) : null)) : null,
    // With no offline row the button stands here: unused names still need a way out.
    archived ? h('div', { class: 'disclose-row' }, h('a', { class: 'peer-arch', id: 'archived-link', href: sessions(true),
      tip: 'Show the archived sessions' },
      'Archived (' + fmtN(archived) + ')'), off.length ? null : cleanBtn()) : null,
    !ps.length && !gs.length ? none(state.peerQ.trim() ? 'Nobody matches "' + state.peerQ.trim() + '".' : 'No one to show yet.') : null,
  ];
  offlineAnim = false; // the fade plays only when the user opens the list, not on every 10 s refresh
  const ae = document.activeElement;
  const keep = ae && host.contains(ae) ? (ae.dataset.handle ? 'h:' + ae.dataset.handle
    : ae.dataset.group ? 'g:' + ae.dataset.group : ae.id || (ae.classList.contains('disclose') ? '__d' : null)) : null;
  host.replaceChildren(...parts.filter(Boolean));
  if (keep) {
    const t = keep === '__d' ? $('.disclose', host) : keep.startsWith('h:') ? host.querySelector('[data-handle="' + CSS.escape(keep.slice(2)) + '"]')
      : keep.startsWith('g:') ? host.querySelector('[data-group="' + CSS.escape(keep.slice(2)) + '"]') : document.getElementById(keep);
    if (t) t.focus({ preventScroll: true });
  }
  paintSideFoot();
}
onRedraw('people', renderPeers);
