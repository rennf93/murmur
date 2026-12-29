/* The page of one session. */
import { h, icon, skRow } from '../dom.js';
import { state } from '../state.js';
import { DATE_SHORT, GROUP_SAYS, SHORT, STATE_SAYS, clientName, lineUnder, machineOf, nameOf, peerOf, peerSince, plural, presenceLine, subjectParts,
  timeEl } from '../format.js';
import { api } from '../api.js';
import { confirmFresh, copyBtn, here, once, openMenu, toast } from '../windows.js';
import { group, sessions as listAt, settings, thread, usage, visit, withAsked } from '../links.js';
import { hand, handed, tell } from '../handover.js';
import { setPageName } from '../rail.js';
import { avatar } from '../people.js';
import { groupCall, loadGroups, loadStatus } from '../store.js';
import { openComposer } from '../compose.js';
import { toList } from '../jump.js';
import { CAP, OLD, STATE_WORD, cut, draw, failure, follow, load, loaded, meter, muted, none, skeleton, twin } from '../rows.js';
import { addToGroup, archive, clearWaiting, groupsOf, landOn, link, live, oldBroker, post, sessions, setRepaint } from '../session-actions.js';
import { PAGE, TABLE, downloadBtn } from '../download.js';
import { start } from '../frame.js';
import { givenName } from '../thread-name.js';
import { commitsCard } from '../commits.js';
import { openHandoff } from '../handoff-window.js';

const WARN = 150; // waiting messages from which the page says what happens at the cap

/* ---------- one session ---------- */
let one = null; // what the page shows: { name, born, waiting, threads, more, editing }
let host = null;
let nodes = null;

const COUNTS = { Unanswered: 'Messages it has not answered', Groups: 'Groups it is in', Threads: 'Threads listed below', Commits: 'Commits it took part in' };
const panel = (title) => {
  const count = h('span', { class: 'muted num', tip: COUNTS[title] });
  const act = h('span', { class: 'panel-act' });
  const body = h('div');
  return { el: h('section', { class: 'panel', 'aria-label': title },
    h('div', { class: 'panel-h' }, h('h2', { text: title }), count, h('span', { class: 'spacer' }), act), body), count, act, body };
};

async function rename(to, say, field) {
  const at = one;
  const from = at.name;
  const target = sessions().find((p) => p.handle === to);
  const merge = !!target && !live(target);
  try {
    if (merge) {
      const sure = await confirmFresh(async () => {
        await Promise.all([loadStatus(), loadGroups()]);
        const mine = peerOf(from);
        const other = sessions().find((p) => p.handle === to);
        const title = 'Merge ' + from + ' into ' + to + '?';
        const confirmLabel = 'Merge with ' + to;
        const no = (text) => ({ id: '', title, confirmLabel, text, off: true });
        if (!mine) return no('There is no session called ' + from + ' any more.');
        if (!other) return no('There is no session called ' + to + ' any more. Save again to rename.');
        if (live(other)) return no(to + ' is running now: pick another name.');
        return {
          id: mine.createdAt + ':' + other.createdAt,
          title,
          confirmLabel,
          text: from + ' takes the name ' + to + '. Its ' + plural(mine.unread || 0, 'waiting message', 'waiting messages') + ' and '
            + plural(groupsOf(from).length, 'group', 'groups')
            + ' move to ' + to + ', which has ' + (other.unread || 0) + ' waiting, and the two become one session. Messages they sent each other stop waiting.'
            + (other.archived ? ' ' + to + ' is archived: the merge brings it back.' : '') + ' This cannot be undone.',
        };
      });
      if (!sure) return;
    }
    at.renaming = true;
    const res = await post(merge ? { action: 'merge', handle: from, into: to } : { action: 'rename', handle: from, to });
    await loadStatus();
    const leaving = at === one && here(field);
    if (leaving) at.editing = null;
    tell(merge ? 'Merged ' + from + ' into ' + res.handle : 'Renamed ' + from + ' to ' + res.handle,
      leaving && { to: link(res.handle), replace: true, rename: true });
  } catch (e) {
    if (at === one && here(field)) say(e.message);
    else toast('Could not ' + (merge ? 'merge ' : 'rename ') + from + ': ' + e.message, 'err');
    // Refreshes skipped the lists while the name was open: fetch them now, or they stay on loading.
    at.renaming = false;
    sessionPage.refresh();
  } finally { at.renaming = false; }
}

function editName() {
  one.editing = 'name';
  const input = h('input', { type: 'text', 'aria-label': 'New name', 'aria-describedby': 'sn-err', maxlength: '48', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false' });
  input.value = one.name;
  const err = h('p', { class: 'err', id: 'sn-err', role: 'alert' });
  const hint = h('p', { class: 'muted' });
  const save = h('button', { type: 'button', class: 'btn btn-primary btn-s', tip: 'Keep the new name', text: 'Save' });
  const done = () => { one.editing = null; nodes.form.hidden = true; nodes.form.replaceChildren(); nodes.rename.focus(); };
  const submit = once(async () => {
    const to = input.value.trim();
    if (!to || to === one.name) { done(); return; }
    await rename(to, (m) => { err.textContent = m; input.setAttribute('aria-invalid', 'true'); input.focus(); }, input);
  });
  input.addEventListener('input', () => {
    const typed = input.value.trim();
    err.textContent = ''; input.removeAttribute('aria-invalid');
    const t = sessions().find((p) => p.handle === typed && p.handle !== one.name);
    hint.textContent = !t ? (typed === one.name ? '' : twin(typed, false))
      : live(t) ? t.handle + ' is a running session: pick another name.' : t.handle + ' is an offline session: saving offers to merge the two.';
    save.textContent = t && !live(t) ? 'Merge with it' : 'Save';
    save.disabled = !!t && live(t);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!save.disabled) submit();
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
  });
  save.addEventListener('click', submit);
  nodes.form.hidden = false;
  nodes.form.replaceChildren(h('div', { class: 'inline-new' }, input, save,
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', onclick: done, text: 'Cancel' })), hint, err);
  input.focus();
  input.select();
}

function editRole(p) {
  one.editing = 'role';
  const input = h('input', { type: 'text', 'aria-label': 'Role', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: 'What it does' });
  input.value = p.role || '';
  const done = () => {
    one.editing = null;
    delete nodes.details.body.dataset.sig;
    paintSession();
    const b = nodes.details.body.querySelector('[data-k="role"]');
    if (b) b.focus();
  };
  const save = once(async () => {
    const at = one;
    const name = at.name;
    try {
      await post({ action: 'role', handle: name, role: input.value });
      await loadStatus();
      toast('Role of ' + name + ' saved');
      if (at === one && here(input)) done();
    } catch (e) { toast('Could not save the role of ' + name + ': ' + e.message, 'err'); }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
  });
  nodes.details.body.querySelector('[data-role]').replaceChildren(h('div', { class: 'inline-new' }, input,
    h('button', { type: 'button', class: 'btn btn-primary btn-s', onclick: save, tip: 'Keep the role', text: 'Save' }),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', onclick: done, text: 'Cancel' })));
  input.focus();
}

function paintWaiting(p) {
  const { waiting } = one;
  const count = p.unanswered ?? p.unread ?? 0;
  nodes.waiting.count.textContent = String(count);
  draw(nodes.waiting.act, String(p.unread > 0), () => (p.unread > 0 ? h('button', { type: 'button', class: 'lk', 'data-k': 'clear',
    tip: 'Drop every message that waits for it', onclick: async () => {
    await clearWaiting([one.name]);
    landOn(nodes.rename);
  }, text: 'Clear all' }) : null));
  const rows = waiting && waiting.messages;
  const sig = JSON.stringify([p.unread, p.backlog, waiting && waiting.old, waiting && waiting.error, rows && rows.map((m) => m.id), one.more]);
  draw(nodes.waiting.body, sig, () => {
    const full = p.backlog >= WARN ? h('div', { class: 'panel-b full-b' }, meter(p, p.backlog + ' of ' + CAP + ' messages waiting'),
      h('p', { class: 'muted',
        text: 'At ' + CAP + ', every message to it is refused, also one sent to a whole group it is in. Wake it, clear these, or archive it.' })) : null;
    if (!waiting) return [full, skRow(), skRow()];
    if (waiting.old) return h('p', { class: 'panel-b note-l', text: OLD });
    if (waiting.error) return [full, h('p', { class: 'panel-b muted', text: waiting.error })];
    if (!rows.length) return [full, none(p.backlog > 0 ? 'Nothing needs an answer. ' + plural(p.backlog, 'notice is', 'notices are') + ' waiting for it.'
      : 'Nothing is waiting for this session.')];
    return [full, ...rows.slice(0, one.more).map((m) => h('div', { class: 'att' }, avatar(m.sender),
      h('div', { class: 'att-t' }, h('b', { text: m.firstLine || '(no text)' }),
        h('small', null, nameOf(m.sender) + ', ', timeEl(m.createdAt))),
      h('a', { class: 'btn btn-outline btn-s', href: thread(m.threadId, m.id), 'data-k': 'w' + m.id, 'aria-label': 'Open m' + m.id,
        tip: 'Read it in its thread',
        text: 'Open' }))),
    rows.length > one.more ? h('div', { class: 'rows-foot' }, h('button', { type: 'button', class: 'text-btn', 'data-k': 'more', tip: 'List more of them',
      onclick: () => {
      const shown = one.more;
      one.more += 20;
      paintSession();
      nodes.waiting.body.querySelectorAll('a.btn')[shown]?.focus();
    }, text: 'Show more' })) : null];
  });
}

const COMPACTED_SAYS = 'How often its context window was compacted, the older part replaced by a summary. From its CLI\u2019s own record, as of its last report';
const CONTEXT_SAYS = 'Tokens in its context window at its newest answer, as of its last report';
const usageLink = (p) => h('a', { class: 'lk', href: withAsked(usage(), { session: p.handle }), 'data-k': 'usage', tip: 'Its tokens by day',
  text: 'Usage details' });
function paintDetails(p) {
  if (one.editing === 'role') return;
  const old = oldBroker();
  draw(nodes.details.body, JSON.stringify([p.handle, p.display, p.role, p.client, p.cwd, p.machine, p.presence, presenceLine(p), p.createdAt, p.runs,
    p.sessionId, one.usage, p.compactions, p.context]), () => {
    const kv = (k, ...v) => [h('dt', { text: k }), h('dd', null, v)];
    return h('div', { class: 'panel-b' }, h('dl', { class: 'kv' },
      kv('Handle', h('span', { class: 'pp-path' }, h('code', { text: p.handle }), copyBtn('handle', p.handle))),
      kv('Role', h('div', { 'data-role': true }, p.role ? p.role + ' ' : null, old ? (p.role ? null : muted('None'))
        : h('button', { type: 'button', class: 'lk', 'data-k': 'role', tip: 'Say what this session does', onclick: () => editRole(p),
          text: p.role ? 'Change' : 'Add a role' }))),
      kv('Client', clientName(p.client) || 'Unknown'),
      // A broker that does not send it, and a name no CLI session stands on: no row.
      p.sessionId ? kv('Session ID', h('span', { class: 'pp-path' }, h('code', { text: p.sessionId }), copyBtn('session ID', p.sessionId))) : null,
      kv('Folder', p.cwd ? h('span', { class: 'pp-path' }, h('code', { text: p.cwd }), copyBtn('folder path', p.cwd)) : muted('Unknown')),
      kv('Machine', p.machine ? machineOf(p.machine) : muted('Unknown')),
      kv('Status', presenceLine(p)),
      one.usage ? kv('Usage', one.usage, ' ', usageLink(p)) : null,
      // Unknown is no row, never 0.
      p.compactions ? kv('Compacted', h('span', { tip: COMPACTED_SAYS, text: plural(p.compactions, 'time', 'times') })) : null,
      p.context ? kv('Context', h('span', { tip: CONTEXT_SAYS, text: SHORT.format(p.context) + ' tokens' })) : null,
      p.createdAt ? kv('First seen', DATE_SHORT.format(p.createdAt)) : null,
      p.runs ? kv('Runs', plural(p.runs, 'session', 'sessions') + ' under this name') : null));
  });
}

/** The field of the Groups panel: built once per page, so what is typed outlives a repaint. */
function newGroupField(at) {
  const input = h('input', { type: 'text', 'data-k': 'gname', 'aria-label': 'New group name', placeholder: 'New group name', maxlength: '33',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const make = h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'gmake', disabled: true, tip: 'Add it to this group, made if new',
    text: 'Create' });
  const hint = h('p', { class: 'muted' });
  const create = once(async () => {
    const name = input.value.trim().replace(/^@/, '');
    const who = at.name;
    if (!name) return;
    try {
      await groupCall(state.groups.some((g) => g.name === name) ? 'add' : 'create', name, [who]);
      toast('Added ' + nameOf(who) + ' to ' + name);
      input.value = ''; make.disabled = true; hint.textContent = '';
      if (at !== one || !here(input)) return;
      paintSession();
      input.focus();
    } catch (e) {
      toast('Could not add ' + nameOf(who) + ' to ' + name + ': ' + e.message, 'err');
      if (at === one && here(input)) input.focus();
    }
  });
  input.addEventListener('input', () => {
    const name = input.value.trim().replace(/^@/, '');
    make.disabled = !name;
    hint.textContent = twin(name, true);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); create(); } });
  make.addEventListener('click', create);
  return [h('div', { class: 'inline-new' }, input, make), hint];
}

function paintGroups(p) {
  const mine = groupsOf(p.handle).map((g) => g.name);
  const at = one;
  nodes.groups.count.textContent = String(mine.length);
  draw(nodes.groups.act, 'add', () => h('button', { type: 'button', class: 'lk', 'data-k': 'add', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    tip: 'Pick a group for it', onclick: (e) => addToGroup(e.currentTarget, [one.name]), text: 'Add to group' }));
  draw(nodes.groups.body, JSON.stringify(mine), () => {
    at.field = at.field || newGroupField(at);
    return h('div', { class: 'panel-b' },
      mine.length ? h('div', { class: 'chips' }, mine.map((g, i) => h('span', { class: 'to-chip' },
        h('a', { href: group(g), 'data-k': 'g:' + g, tip: GROUP_SAYS }, cut(g)),
        h('button', { type: 'button', 'data-k': 'x:' + g, 'aria-label': 'Remove from ' + g, tip: 'Take it out of this group', onclick: once(async () => {
          try {
            await groupCall('remove', g, [at.name]);
            toast('Removed ' + nameOf(at.name) + ' from ' + g);
            if (at !== one || !here(nodes.groups.body)) return;
            paintSession();
            const left = nodes.groups.body.querySelectorAll('.to-chip button');
            if (left.length) left[Math.min(i, left.length - 1)].focus(); else nodes.groups.act.querySelector('button').focus();
          } catch (e) { toast('Could not remove ' + nameOf(at.name) + ' from ' + g + ': ' + e.message, 'err'); }
        }) }, icon('x', 'xs'))))) : none('Not in any group.'),
      at.field);
  });
}

function paintThreads(p) {
  draw(nodes.threads.act, 'show', () => h('button', { type: 'button', class: 'lk', 'data-k': 'show', tip: 'Every thread it is in',
    onclick: () => visit(toList({ list: 'threads', with: one.name })),
    text: 'Show in chat' }));
  const rows = one.threads;
  const under = (t) => lineUnder(givenName(t) || t.first, t.latest, t.participants);
  draw(nodes.threads.body, JSON.stringify(rows && rows.map((t) => [t.threadId, givenName(t), t.first, under(t), t.lastAt])), () => {
    if (!rows) return [skRow(), skRow()];
    if (!rows.length) return none('No threads yet.');
    return rows.map((t) => {
      const sp = subjectParts(givenName(t), t.first);
      return h('div', { class: 'att' }, h('span', { class: 'att-ic' }, icon('message', 's')),
        h('a', { class: 'att-t', href: thread(t.threadId), 'data-k': 't' + t.threadId, tip: 'Open this thread' },
          h('b', null, sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, sp.text || '(no subject)'),
          h('small', { text: under(t) })),
        timeEl(t.lastAt, 'muted num'),
        h('a', { class: 'btn btn-outline btn-s', href: thread(t.threadId), 'aria-label': 'Open t' + t.threadId, tip: 'Open this thread', text: 'Open' }));
    });
  });
}

function paintCommits(name) {
  draw(nodes.commits.body, 'commits ' + name, () => commitsCard({ session: name }, nodes.commits.count));
  draw(nodes.commits.act, 'commits ' + name, () => downloadBtn('the commits of this session', TABLE, (read, ctx) => read.commits(ctx, { session: name })));
}
function paintSession(error) {
  if (!one) return;
  const p = loaded ? sessions().find((x) => x.handle === one.name) || (one.renaming ? null : follow(sessions(), 'handle', one.name, one.born)) : null;
  if (!p && loaded && one.renaming) return;
  // Renamed elsewhere: the same session, told by when it was made. What is open and typed stays.
  if (p && p.handle !== one.name) {
    toast(one.name + ' is now ' + p.handle, 'info');
    const input = one.editing === 'name' ? nodes.form.querySelector('input') : null;
    if (input && input.value === one.name) input.value = p.handle;
    one.name = p.handle;
    history.replaceState(history.state, '', link(p.handle));
  }
  if (!p) {
    nodes.all.hidden = true;
    nodes.gone.hidden = false;
    nodes.gone.replaceChildren(!loaded ? (error ? failure(error, () => sessionPage.refresh()) : skeleton())
      : h('div', { class: 'empty lost fade-in' }, h('p', { class: 'empty-t', text: 'There is no session called ' + one.name + '.' }),
        h('a', { class: 'lk', href: listAt(), tip: 'Back to the list', text: 'All sessions' })));
    return;
  }
  one.born = p.createdAt;
  nodes.all.hidden = false;
  nodes.gone.hidden = true;
  draw(nodes.av, p.handle + p.presence, () => { const a = avatar(p.handle, 'l', p.presence); a.classList.add('hero'); return a; });
  setPageName(nameOf(p.handle));
  const since = peerSince(p);
  draw(nodes.meta, JSON.stringify([p.presence, since && Math.round(since / 60000), p.client, p.machine, p.archived]), () => [
    STATE_WORD[p.presence] || p.presence, since != null ? [' ', timeEl(since, 'num', true)] : null,
    ' \u00b7 ' + (clientName(p.client) || 'Unknown client') + ' on ' + (p.machine ? machineOf(p.machine) : 'an unknown machine'),
    p.archived ? [' ', h('span', { class: 'badge', tip: STATE_SAYS.archived, text: 'Archived' })] : null]);
  nodes.old.hidden = !oldBroker();
  nodes.save.hidden = oldBroker();
  nodes.rename.disabled = oldBroker();
  paintWaiting(p);
  paintDetails(p);
  paintGroups(p);
  paintThreads(p);
  paintCommits(p.handle);
  nodes.direct.hidden = !one.direct;
  if (one.direct) nodes.direct.href = thread(one.direct);
}

const usageLine = (s) => (s?.fresh == null ? 'Tokens not reported in the last 14 days.'
  : SHORT.format(s.fresh) + ' new tokens and ' + SHORT.format(s.cached) + ' from cache in the last 14 days.');

async function fetchMore(mine) {
  const name = mine.name;
  // Usage is asked once per visit: the broker needs up to 100 ms for it, and this runs on every event.
  // shortcut: the direct channel is looked for among the 50 newest threads, the broker's largest page; ask for it by name when it can.
  const [inbox, threads, used] = await Promise.allSettled([api('/api/inbox?handle=' + name), api('/api/threads?limit=50&participant=' + name),
    mine.usage === undefined ? api('/api/usage?days=14') : null]);
  if (mine !== one || mine.name !== name) return;
  if (used.value?.days) mine.usage = usageLine(used.value.sessions.find((s) => s.handle === name));
  if (inbox.status === 'fulfilled') {
    // A broker of 0.6.0 ignores the handle and answers with the owner's own inbox: never show that here.
    const r = inbox.value;
    mine.waiting = r.handle !== name ? { old: true } : { messages: r.threads.flatMap((t) => t.messages).sort((a, b) => b.id - a.id) };
  } else if (!mine.waiting) mine.waiting = { error: inbox.reason.message };
  if (threads.status === 'fulfilled') {
    mine.threads = threads.value.slice(0, 5);
    mine.direct = threads.value.find((t) => t.direct === name)?.threadId;
  }
}

function build() {
  host.classList.add('grp', 'ses');
  const av = h('span', { class: 'ph-av' });
  const form = h('div', { class: 'ph-form', hidden: true });
  const meta = h('p', { class: 'num', tip: 'Its state, its program and its machine' });
  const renameBtn = h('button', { type: 'button', class: 'btn btn-outline btn-s', tip: 'Change its handle', onclick: editName }, icon('pencil', 's'), 'Rename');
  const msg = h('button', { type: 'button', class: 'btn btn-primary btn-s', tip: 'Write to this session', onclick: () => openComposer({ to: [one.name] }) },
    icon('message', 's'), 'Message');
  const more = h('button', { type: 'button', class: 'icon-btn sm', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'More actions',
    onclick: (e) => {
    const p = peerOf(one.name);
    openMenu(e.currentTarget, [
      { label: 'Clear waiting messages', icon: 'check2', disabled: !(p.unread > 0), run: () => clearWaiting([p.handle]) },
      p.archived ? { label: 'Unarchive', icon: 'archive', run: () => archive([p.handle], false) }
        : { label: 'Archive', icon: 'archive', disabled: oldBroker() || live(p), sub: live(p) ? 'Only while offline' : null, run: () => archive([p.handle]) },
    ], { label: 'More actions' });
  } }, icon('dots', 's'));
  const handoff = h('button', { type: 'button', class: 'btn btn-outline btn-s', tip: 'One page a new session goes on from',
    onclick: () => openHandoff({ session: one.name }) }, icon('arrow', 's'), 'Handoff');
  const direct = h('a', { class: 'btn btn-outline btn-s', hidden: true, tip: 'Everything only you and it wrote' }, icon('message', 's'), 'Direct channel');
  const old = h('p', { class: 'note-l', hidden: true, text: 'Rename, role, archive and clear: ' + OLD });
  const waiting = panel('Unanswered');
  const details = panel('Details');
  const groups = panel('Groups');
  const threads = panel('Threads');
  const commits = panel('Commits');
  waiting.body.className = 'panel-rows';
  const save = downloadBtn('this session', PAGE, (read, ctx) => read.session(ctx, one.name), { title: () => one.name });
  const all = h('div', { class: 'ph-body' },
    h('div', { class: 'ph' }, av, h('div', { class: 'ph-t' }, form, meta), h('div', { class: 'ph-btns' }, renameBtn, msg, direct, handoff, save, more)), old,
    h('div', { class: 'duo' }, h('div', { class: 'col' }, waiting.el, groups.el), h('div', { class: 'col' }, details.el)), threads.el, commits.el);
  const gone = h('div', { class: 'ph-body', hidden: true });
  host.append(h('div', { class: 'page-in' }, all, gone));
  nodes = { all, gone, av, form, meta, rename: renameBtn, direct, save, old, waiting, details, groups, threads, commits };
}

export const sessionPage = {
  id: 'session',
  every: 4000,
  asks: ['inbox'],
  parent: 'sessions',
  up: () => h('a', { class: 'up', href: listAt(), tip: 'Back to the list' }, icon('left', 's'), h('span', { class: 'btn-text', text: 'Sessions' })),
  open(node, args) {
    const name = args[0];
    if (!name) { visit(listAt(), { replace: true }); return null; }
    if (!host) { host = node; build(); }
    if (!one || one.name !== name) {
      one = { name, born: 0, waiting: null, threads: null, more: 6, editing: null, renaming: false, field: null };
      nodes.form.hidden = true;
      nodes.form.replaceChildren();
      for (const x of [nodes.waiting, nodes.details, nodes.groups, nodes.threads, nodes.commits]) { delete x.body.dataset.sig; delete x.act.dataset.sig; }
      host.scrollTop = 0;
    }
    hand({ opened: name });
    setPageName(nameOf(name));
    setRepaint(() => sessionPage.refresh());
    paintSession();
    const want = args[1] === 'rename';
    return sessionPage.refresh().then(() => {
      if (!want || !one || one.name !== name) return;
      history.replaceState(history.state, '', link(name));
      if (peerOf(name) && !oldBroker()) editName();
    });
  },
  async refresh() {
    if (!one) return;
    const mine = one;
    const error = await load(host);
    if (mine !== one || host.hidden) return;
    // The owner has no page of its own here; who the owner is comes with the first answer.
    if (mine.name === state.owner) { visit(settings(), { replace: true }); return; }
    paintSession(error);
    if (handed.rename) { handed.rename = false; nodes.rename.focus(); }
    // During a rename a status answer may still list the old name, and asking with it is refused.
    if (error || mine.renaming || !sessions().some((p) => p.handle === mine.name)) return;
    await fetchMore(mine);
    if (mine === one && !host.hidden) paintSession();
  },
};

start(sessionPage);
