/* The window that makes a group, and the frame of the group windows. */
import { h, icon } from './dom.js';
import { nameOf } from './format.js';
import { closeLayer, here, once, openLayer, toast } from './windows.js';
import { go } from './nav.js';
import { avatar } from './people.js';
import { makePicker } from './picker.js';
import { groupCall } from './store.js';
import { clean, groupOf, href, twin } from './rows.js';

export function win(title, body, focus) {
  const layer = document.getElementById('group-layer');
  layer.onclick = (e) => { if (e.target.closest('[data-close]')) closeLayer(layer); };
  layer.querySelector('h2').textContent = title;
  layer.querySelector('.win-body').replaceChildren(...body.filter(Boolean));
  openLayer(layer, focus);
}
export const closeWin = () => closeLayer(document.getElementById('group-layer'));
let atName = null; // the group just made here: its page takes the focus to its name
/** True once for the group just made. */
export function takeNamed(name) {
  if (atName !== name) return false;
  atName = null;
  return true;
}
export function newGroup(preset = []) {
  const members = preset.slice();
  const nameErr = h('p', { class: 'err', id: 'ng-err', role: 'alert' });
  const memberErr = h('p', { class: 'err', role: 'alert' });
  const nameIn = h('input', { id: 'ng-name', type: 'text', maxlength: '33', placeholder: 'For example reviewers', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', 'aria-describedby': 'ng-err' });
  const chips = h('span', { class: 'to-chips' });
  const hint = h('p', { class: 'muted' });
  const create = h('button', { type: 'button', class: 'btn btn-primary', disabled: true, text: 'Create group' });
  const say = (text) => { nameErr.textContent = text; if (text) nameIn.setAttribute('aria-invalid', 'true'); else nameIn.removeAttribute('aria-invalid'); };
  const paint = () => {
    chips.replaceChildren(...members.map((hd) => h('span', { class: 'to-chip' }, avatar(hd), h('span', { class: 'clip', title: nameOf(hd), text: nameOf(hd) }),
      h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), onclick: () => {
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
  const submit = once(async () => {
    if (create.disabled) return;
    create.disabled = true;
    const name = clean(nameIn.value);
    try {
      await groupCall('create', name, members.slice());
      toast('Created group ' + name);
      if (here(nameIn)) { closeWin(); atName = name; go(href(name)); }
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
    h('div', { class: 'field' }, h('label', { for: picker.input.id, text: 'Members' }), picker.el, memberErr),
    h('div', { class: 'win-foot' }, h('button', { type: 'button', class: 'btn btn-ghost', 'data-close': true, text: 'Cancel' }), create),
  ], nameIn);
}
