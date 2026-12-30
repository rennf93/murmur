/* The page of one group: its head, its tabs and the shown one. */
import { el, h, icon } from '../dom.js';
import { PAGE, downloadBtn, exportItem } from '../download.js';
import { state } from '../state.js';
import { DATE_SHORT, peerOf, plural } from '../format.js';
import { copyBtn, openMenu, toast } from '../windows.js';
import { groups, visit } from '../links.js';
import { hand, handed } from '../handover.js';
import { setPageName } from '../rail.js';
import { openComposer } from '../compose.js';
import { draw, failure, follow, groupOf, href, load, loaded, skeleton, youStart } from '../rows.js';
import { takeNamed } from '../new-group.js';
import { openHandoff } from '../handoff-window.js';
import { conversationTab, decisionsTab, membersTab, oldBroker } from '../group-tabs.js';
import { topicsTab } from '../group-threads.js';
import { unsettled } from '../group-facts.js';
import { settingsTab } from '../group-settings.js';
import { aboutHead } from '../group-about.js';
import { start } from '../frame.js';

const TABS = [['threads', 'Threads'], ['conversation', 'Conversation'], ['decisions', 'Decisions'], ['members', 'Members'], ['settings', 'Settings']];

/** The tab's group was deleted: the page lets go of it, unless the owner has moved on. */
function drop(at) {
  if (one !== at || host.hidden) return false;
  one = null;
  return true;
}

const TAB_SAYS = { threads: 'Every thread of the group', conversation: 'The thread a message to the group joins', decisions: 'What it decided',
  members: 'Who is in it', settings: 'Name, what it is for, conversation and who starts threads' };
const MAKE = { threads: topicsTab, conversation: conversationTab, decisions: decisionsTab, members: membersTab, settings: (at) => settingsTab(at, drop) };

/* ---------- one group: the page ---------- */
let one = null; // what the page shows: { name, tab, born, view }
let host = null;
let nodes = null;

function build() {
  host.classList.add('grp');
  const about = h('div', { class: 'group-head' });
  const meta = h('p', { class: 'num', tip: 'Who is in it and what was sent to it' });
  const msg = h('button', { type: 'button', class: 'btn btn-outline btn-s', tip: 'Write to the group, in its conversation',
    onclick: () => openComposer({ to: ['@' + one.name], newThread: false }) },
    icon('send', 's'), 'Message');
  const fresh = h('button', { type: 'button', class: 'btn btn-primary btn-s', tip: 'Start a thread of its own',
    onclick: () => openComposer({ to: ['@' + one.name], newThread: true }) },
    icon('plus', 's'), 'New thread');
  const handOver = () => openHandoff({ group: one.name });
  const handoff = h('button', { type: 'button', class: 'btn btn-outline btn-s off-phone', tip: 'One page a new session goes on from',
    onclick: handOver }, icon('arrow', 's'), 'Handoff');
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Group' });
  const edges = () => {
    tabs.classList.toggle('more-l', tabs.scrollLeft > 1);
    tabs.classList.toggle('more-r', tabs.scrollLeft < tabs.scrollWidth - tabs.clientWidth - 1);
  };
  tabs.addEventListener('scroll', edges, { passive: true });
  new ResizeObserver(edges).observe(tabs);
  tabs.addEventListener('keydown', (e) => {
    const all = [...tabs.children];
    const i = all.indexOf(e.target);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (i < 0 || next === undefined) return;
    e.preventDefault();
    const to = all[(next + all.length) % all.length];
    // The page that comes puts the focus on its tab.
    hand({ tab: true });
    visit(to.getAttribute('href'), { replace: true });
  });
  tabs.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); e.target.click(); } });
  const saved = ['this group', PAGE, (read, ctx) => read.group(ctx, one.name), { title: () => '@' + one.name }];
  const save = downloadBtn(...saved);
  save.classList.add('off-phone');
  const more = h('button', { type: 'button', class: 'icon-btn sm on-phone', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'More actions',
    onclick: () => openMenu(more, [{ label: 'Handoff', icon: 'arrow', run: handOver },
      ...(save.hidden ? [] : [exportItem(saved[0], () => more, ...saved.slice(1))])], { align: 'end', label: 'More actions' }) }, icon('dots', 's'));
  const head = h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, about, meta),
    h('div', { class: 'ph-btns' }, fresh, msg, copyBtn('group handle', () => '@' + one.name),
      handoff, save, more));
  const panel = h('div', { class: 'tab-panel', role: 'tabpanel', id: 'group-tab' });
  const body = h('div', { class: 'ph-body' });
  host.append(h('div', { class: 'page-in' }, head, tabs, panel, body));
  nodes = { about, meta, head, tabs, panel, body, save };
}

function leaveView() {
  if (one && one.view) { one.view.leave(); one.view = null; }
}

const nameIt = (name, tab) => setPageName(name, ', ' + TABS.find((t) => t[0] === tab)[1]);

const COUNTS = { threads: 'Threads of this group', decisions: 'Decisions in its threads', members: 'Its members' };
/** What stands behind a tab's name. A broker that does not count leaves it bare. */
const countOf = (g, id) => ({ threads: g.threads, decisions: g.decisions, members: g.members.length })[id];
function paintTabs(g) {
  draw(nodes.tabs, JSON.stringify([one.tab, one.name, g.threads, g.members.length, g.decisions]), () => TABS.map(([id, label]) => {
    const n = countOf(g, id);
    return h('a', { href: href(one.name, id), role: 'tab', 'data-k': id, tip: TAB_SAYS[id], 'aria-selected': String(id === one.tab),
      'aria-controls': 'group-tab',
      tabindex: id === one.tab ? '0' : '-1' }, label, n === undefined ? null : h('span', { class: 'num', tip: COUNTS[id], text: ' ' + n }));
  }));
}

/** The threads that wait stand first on the Threads tab. */
function waitingLink(g) {
  const { n, word } = unsettled(g);
  return n ? h('a', { class: 'who-link', 'data-k': 'waiting', href: href(g.name), tip: 'Its threads, those that wait first', text: n + ' ' + word })
    : n + ' ' + word;
}

/** Header, tabs and the shown tab. Called when the address changes and on every refresh. */
function paintGroup(error) {
  // Renamed elsewhere: the same group, told by when it was made, under its new name.
  const g = loaded ? follow(state.groups, 'name', one.name, one.born) : null;
  if (g && g.name !== one.name) {
    if (!one.renaming) toast('@' + one.name + ' is now @' + g.name, 'info');
    one.name = g.name;
    history.replaceState(history.state, '', href(g.name, one.tab) + location.search);
  }
  if (!g) {
    leaveView();
    if (loaded) setPageName(one.name); else nameIt(one.name, one.tab);
    host.classList.remove('fill');
    nodes.head.hidden = nodes.tabs.hidden = nodes.panel.hidden = true;
    nodes.body.hidden = false;
    delete nodes.body.dataset.sig;
    nodes.body.replaceChildren(!loaded ? (error ? failure(error, () => groupPage.refresh()) : skeleton())
      : h('div', { class: 'empty lost fade-in' }, h('p', { class: 'empty-t', text: 'There is no group called ' + one.name + '.' }),
        h('a', { class: 'lk', href: groups(), tip: 'Back to the list', text: 'All groups' })));
    return;
  }
  one.born = g.createdAt;
  nodes.head.hidden = nodes.tabs.hidden = nodes.panel.hidden = false;
  nodes.body.hidden = true;
  nameIt(g.name, one.tab);
  nodes.save.hidden = oldBroker(g);
  if (takeNamed(g.name)) { el.pageTitle.tabIndex = -1; el.pageTitle.focus({ preventScroll: true }); }
  // An older broker keeps neither.
  draw(nodes.about, JSON.stringify([g.name, g.description, g.note, oldBroker(g)]), () => (oldBroker(g) ? [] : aboutHead(g)));
  const gone = g.members.filter((hd) => (peerOf(hd) || {}).presence === 'offline').length;
  const said = [plural(g.members.length, 'member', 'members') + (gone ? ', ' + gone + ' gone' : ''),
    ...(oldBroker(g) ? [] : [plural(g.week, 'message', 'messages') + ' this week', waitingLink(g)]),
    'created ' + DATE_SHORT.format(g.createdAt) + youStart(g)];
  // Said again only when it changed, so that the link keeps the focus.
  draw(nodes.meta, said.map((x) => x.textContent ?? x).join(), () => said.flatMap((x, i) => (i ? [' \u00b7 ', x] : [x])));
  paintTabs(g);
  const on = nodes.tabs.querySelector('[data-k="' + one.tab + '"]');
  // Once for each tab: a refresh leaves a reader who scrolled down where they are.
  if (on && !one.view) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (on && handed.tab) { handed.tab = false; on.focus(); }
  nodes.tabs.dispatchEvent(new Event('scroll'));
  host.classList.toggle('fill', one.tab === 'conversation');
  if (!one.view) {
    one.view = MAKE[one.tab](one);
    nodes.panel.setAttribute('aria-label', TABS.find((t) => t[0] === one.tab)[1]);
    nodes.panel.replaceChildren(one.view.el);
  }
  one.view.refresh();
  if (handed.describe && one.tab === 'settings') { handed.describe = false; nodes.panel.querySelector('#group-for').focus(); }
}

export const groupPage = {
  id: 'group',
  every: 4000,
  asks: ['inbox', 'threads', 'pins'],
  parent: 'groups',
  up: () => h('a', { class: 'up', href: groups(), tip: 'Back to the list' }, icon('left', 's'), h('span', { class: 'btn-text', text: 'Groups' })),
  open(node, args) {
    const name = args[0];
    if (!name) { visit(groups(), { replace: true }); return null; }
    if (!host) { host = node; build(); }
    const tab = TABS.some((t) => t[0] === args[1]) ? args[1] : 'threads';
    if (args[1] === 'topics') history.replaceState(history.state, '', href(name, tab) + location.search); // the tab's former address
    if (!one || one.name !== name || one.tab !== tab) {
      leaveView();
      // The same group on another tab keeps what tells it apart after a rename.
      one = { name, tab, born: one && one.name === name ? one.born : 0, view: null };
      host.scrollTop = 0;
    }
    nameIt(name, tab);
    // What is known shows at once; the broker's answer follows.
    if (!loaded || groupOf(name)) paintGroup(null);
    return groupPage.refresh();
  },
  async refresh() {
    if (!one) return;
    const mine = one;
    const error = await load(host);
    if (mine === one && !host.hidden) paintGroup(error);
  },
};

start(groupPage);
