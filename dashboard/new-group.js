/* The window that makes a group, and the frame of the group windows. */
import { h, icon } from './dom.js';
import { nameOf } from './format.js';
import { closeLayer, here, once, openLayer, toast } from './windows.js';
import { handed, tell } from './handover.js';
import { avatar } from './people.js';
import { makePicker } from './picker.js';
import { groupCall } from './store.js';
import { LINE, WHO_SAYS, clean, groupOf, href, twin, whoStarts } from './rows.js';

export function win(title, body, focus, onClose) {
  const layer = document.getElementById('group-layer');
  layer.onclick = (e) => { if (e.target.closest('[data-close]')) closeLayer(layer); };
  layer.querySelector('h2').textContent = title;
  layer.querySelector('.win-body').replaceChildren(...body.filter(Boolean));
  // The focus goes into the window also where nothing in it asks for it.
  openLayer(layer, focus || layer.querySelector('.icon-btn'), onClose);
}
export const closeWin = () => closeLayer(document.getElementById('group-layer'));
/** True once for the group just made: its page takes the focus to its name. */
export function takeNamed(name) {
  if (handed.named !== name) return false;
  handed.named = null;
  return true;
}
/** What a new group gets after it is made. A part that fails is said, and the group stands. */
async function more(name, starters, description) {
  const but = (what) => (e) => toast('Group ' + name + ' was made' + what + ': ' + e.message, 'err');
  if (starters === 'owner') await groupCall('starters', name, null, { starters }).catch(but(', but everyone in it still starts threads'));
  if (description) await groupCall('about', name, null, { description }).catch(but(' without its description'));
}
export function newGroup(preset = []) {
  const members = preset.slice();
  const nameErr = h('p', { class: 'err', id: 'ng-err', role: 'alert' });
  const memberErr = h('p', { class: 'err', role: 'alert' });
  const nameIn = h('input', { id: 'ng-name', type: 'text', maxlength: '33', placeholder: 'For example reviewers', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', 'aria-describedby': 'ng-err' });
  const aboutIn = h('input', { id: 'ng-for', type: 'text', maxlength: String(LINE), autocomplete: 'off', placeholder: 'What the group works on' });
  const chips = h('span', { class: 'to-chips' });
  const hint = h('p', { class: 'muted' });
  const create = h('button', { type: 'button', class: 'btn btn-primary', disabled: true, tip: 'Make the group with these members', text: 'Create group' });
  const say = (text) => { nameErr.textContent = text; if (text) nameIn.setAttribute('aria-invalid', 'true'); else nameIn.removeAttribute('aria-invalid'); };
  const paint = () => {
    chips.replaceChildren(...members.map((hd) => h('span', { class: 'to-chip' }, avatar(hd), h('span', { class: 'clip', text: nameOf(hd) }),
      h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), tip: 'Take out of the new group', onclick: () => {
        members.splice(members.indexOf(hd), 1);
        paint();
        picker.input.focus();
      } }, icon('x', 'xs')))));
    const taken = groupOf(clean(nameIn.value));
    say(taken ? 'A group called ' + taken.name + ' already exists.' : '');
    hint.textContent = taken ? '' : twin(clean(nameIn.value), true);
    create.disabled = !clean(nameIn.value) || !!taken;
  };
  const picker = makePicker({ chips, placeholder: 'Add people', exclude: () => members, onError: (m) => { memberErr.textContent = m; },
    onPick: (hd) => { members.push(hd); memberErr.textContent = ''; paint(); }, onBackspace: () => { members.pop(); paint(); } });
  let starters = 'all';
  const says = h('p', { class: 'muted', text: WHO_SAYS[starters] });
  const who = whoStarts(starters, (v) => { starters = v; says.textContent = WHO_SAYS[v]; });
  const submit = once(async () => {
    if (create.disabled) return;
    create.disabled = true;
    const name = clean(nameIn.value);
    try {
      await groupCall('create', name, members.slice());
      await more(name, starters, aboutIn.value.trim());
      const leaving = here(nameIn);
      if (leaving) closeWin();
      tell('Created group ' + name, leaving && { to: href(name), named: name });
    } catch (e) {
      if (!here(nameIn)) { toast('Could not create group ' + name + ': ' + e.message, 'err'); return; }
      say(e.message); create.disabled = false; nameIn.focus();
    }
  });
  nameIn.addEventListener('input', paint);
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  create.addEventListener('click', submit);
  paint();
  win('New group', [
    h('div', { class: 'field' }, h('label', { for: 'ng-name', text: 'Name' }), nameIn, nameErr, hint),
    h('div', { class: 'field' }, h('label', { for: 'ng-for', text: 'Description' }), aboutIn),
    h('div', { class: 'field' }, h('label', { for: picker.input.id, text: 'Members' }), picker.el, memberErr),
    h('div', { class: 'field' }, h('span', { class: 'set-l', text: 'Who starts threads' }), who, says),
    h('div', { class: 'win-foot' }, h('button', { type: 'button', class: 'btn btn-ghost', 'data-close': true, text: 'Cancel' }), create),
  ], nameIn);
}
