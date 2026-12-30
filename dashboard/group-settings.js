/* The Settings tab of one group. */
import { h, icon } from './dom.js';
import { state } from './state.js';
import { plural } from './format.js';
import { confirmFresh, here, once, toast } from './windows.js';
import { groups } from './links.js';
import { tell } from './handover.js';
import { groupCall, loadGroups } from './store.js';
import { OLD, WHO_SAYS, clean, follow, groupOf, href, note, twin, whoStarts } from './rows.js';
import { aboutSection } from './group-about.js';
import { chooseConversation, oldBroker, threadOf, titleOf } from './group-tabs.js';

/* The Settings tab. Its parts share one object, tb: the group's tab (at), the name it last showed (was) and the fields. */
const sayUses = ({ at, uses }) => { uses.textContent = 'Members use @' + at.name + '. Renaming updates past messages too.'; };
function nameField(tb) {
  const { at, stale } = tb;
  const nameIn = h('input', { type: 'text', id: 'gs-name', 'aria-label': 'Group name', 'aria-describedby': 'gs-err', maxlength: '33', autocomplete: 'off',
    autocapitalize: 'off', spellcheck: 'false', disabled: stale });
  nameIn.value = tb.was;
  const hint = h('p', { class: 'muted' });
  const uses = h('span', { class: 'set-d' });
  Object.assign(tb, { nameIn, hint, uses });
  sayUses(tb);
  const err = h('p', { class: 'err', id: 'gs-err', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn btn-outline btn-s', disabled: true, tip: 'Keep the new name', text: 'Rename' });
  Object.assign(tb, { err, save });
  const rename = once(async () => {
    if (save.disabled) return;
    const to = clean(nameIn.value);
    const from = at.name;
    save.disabled = true;
    at.renaming = true;
    try {
      await groupCall('rename', from, null, { to });
      tell('Renamed to @' + to, here(nameIn) && { to: href(to, 'settings'), replace: true });
    } catch (e) {
      if (!here(nameIn)) { toast('Could not rename @' + from + ': ' + e.message, 'err'); return; }
      err.textContent = e.message; nameIn.setAttribute('aria-invalid', 'true'); nameIn.focus(); save.disabled = false;
    } finally { at.renaming = false; }
  });
  nameIn.addEventListener('input', () => {
    const to = clean(nameIn.value);
    err.textContent = ''; nameIn.removeAttribute('aria-invalid'); save.disabled = !to || to === at.name;
    hint.textContent = to === at.name ? '' : twin(to, true);
  });
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rename(); } });
  save.addEventListener('click', rename);
}
function conversationButtons(tb) {
  const { at, stale } = tb;
  const current = h('span', { class: 'set-d' });
  const choose = h('button', { type: 'button', class: 'btn btn-outline btn-s', disabled: stale, 'aria-haspopup': 'dialog', text: 'Choose another',
    tip: 'Make another thread its conversation',
    onclick: () => chooseConversation(groupOf(at.name), () => paintSettings(tb)) });
  const fresh = h('button', { type: 'button', class: 'btn btn-outline btn-s', disabled: true, text: 'Start a new one',
    tip: 'The next message opens a new thread', onclick: once(async () => {
    const name = at.name;
    try {
      await groupCall('conversation', name, null, { threadId: null });
      toast('The next message to @' + name + ' starts a new conversation');
      if (!here(fresh)) return;
      paintSettings(tb);
      choose.focus();
    } catch (e) { toast('Could not start a new conversation for @' + name + ': ' + e.message, 'err'); }
  }) });
  Object.assign(tb, { current, choose, fresh });
}
const startsOf = (name) => (groupOf(name) || {}).starters || 'all';
const showStarters = ({ pick, says }, starters) => { pick.set(starters); says.textContent = WHO_SAYS[starters]; };
function startersRow(tb) {
  const { at, stale } = tb;
  tb.says = h('span', { class: 'set-d', text: WHO_SAYS[startsOf(at.name)] });
  const pick = whoStarts(startsOf(at.name), async (starters) => {
    const name = at.name;
    showStarters(tb, starters);
    try {
      await groupCall('starters', name, null, { starters });
      toast(starters === 'owner' ? 'Only you start threads in @' + name : 'Everyone in @' + name + ' starts threads');
    } catch (e) {
      // A broker that does not know the action says which ones it does.
      toast('Could not change who starts threads in @' + name + ': ' + (e.message.startsWith('action must be') ? OLD : e.message), 'err');
      showStarters(tb, startsOf(name));
    }
  });
  for (const b of pick.children) b.disabled = stale;
  tb.pick = pick;
  return h('div', { class: 'set-row' }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: 'Who starts threads' }),
    tb.says), h('div', { class: 'set-ctl' }, pick));
}
function deleteButton(at, drop) {
  return h('button', { type: 'button', class: 'btn btn-ghost btn-s btn-danger-t', tip: 'Delete it after you confirm', onclick: once(async () => {
    const clicked = at.name;
    const born = at.born;
    let name = clicked;
    try {
      const sure = await confirmFresh(async () => {
        await loadGroups();
        const g = follow(state.groups, 'name', clicked, born);
        name = g ? g.name : clicked;
        const title = 'Delete group \u201c' + name + '\u201d?';
        const confirmLabel = 'Delete group';
        if (!g) return { id: 0, title, confirmLabel, text: 'There is no group called ' + name + ' any more.', off: true };
        return { id: g.createdAt, title, confirmLabel, text: (g.createdAt === born ? '' : 'This is another group under the same name, made since. ')
          + 'The group goes away. ' + (g.members.length ? 'Its ' + plural(g.members.length, 'member stays', 'members stay') + ' and nothing' : 'Nothing')
          + ' already sent changes.' };
      });
      if (!sure) return;
      await groupCall('delete', name);
      tell('Deleted group ' + name, drop(at) && { to: groups(), replace: true, land: true });
    } catch (e) { toast('Could not delete @' + name + ': ' + e.message, 'err'); }
  }) }, icon('trash', 's'), 'Delete group');
}
async function paintSettings(tb) {
  const { at, stale, nameIn, save, fresh, current } = tb;
  const name = at.name;
  const g = groupOf(name);
  if (!g) return;
  if (name !== tb.was) {
    // Renamed elsewhere: a name being typed stays as typed.
    if (nameIn.value === tb.was) nameIn.value = name;
    tb.was = name;
    save.disabled = !clean(nameIn.value) || clean(nameIn.value) === name;
    sayUses(tb);
  }
  showStarters(tb, g.starters || 'all');
  tb.about.refresh();
  fresh.disabled = stale || !g.threadId;
  if (!g.threadId) { current.textContent = 'None. The next message to @' + name + ' starts one.'; return; }
  const t = await threadOf(g.threadId).catch(() => null);
  current.textContent = titleOf(g.threadId) + (t ? ', ' + plural(t.messages, 'message', 'messages') : '');
}
export function settingsTab(at, drop) {
  const tb = { at, was: at.name };
  tb.stale = oldBroker(groupOf(tb.was));
  nameField(tb);
  conversationButtons(tb);
  const del = deleteButton(at, drop);
  tb.about = aboutSection(at, tb.stale);
  const { stale, nameIn, hint, uses, err, save, current, choose, fresh } = tb;
  const section = (title, ...rows) => h('section', { class: 'set-sec', 'aria-label': title }, h('h2', { text: title }), h('div', { class: 'set-card' }, rows));
  const col = (sec) => h('div', { class: 'col' }, sec);
  const el = h('div', { class: 'gset' }, stale ? note('Renaming, what it is for, the conversation and who starts threads: ' + OLD) : null,
    h('div', { class: 'duo' },
      col(section('Group',
        h('div', { class: 'set-row full' }, h('div', { class: 'set-t' }, h('label', { class: 'set-l', for: 'gs-name', text: 'Name' }), uses),
          h('div', { class: 'field' }, h('div', { class: 'inline-new' }, nameIn, save), err, hint)))),
      col(section('Threads',
        h('div', { class: 'set-row' }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: 'Current conversation' }), current),
          h('div', { class: 'set-ctl' }, choose, fresh)),
        startersRow(tb)))),
    section('What it is for', tb.about.el),
    section('Delete', h('div', { class: 'set-row slim' }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: 'Delete this group' }),
      h('span', { class: 'set-d', text: 'Its members and every message stay.' })), del)));
  return { el, refresh: () => paintSettings(tb), leave() {} };
}
