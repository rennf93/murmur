/* Tags in a message box: the list at the caret, the line that counts whom they add, the question before @everyone. */
import { h, px } from './dom.js';
import { onRedraw, state } from './state.js';
import { nameOf, plural } from './format.js';
import { avatar, groupAv } from './people.js';
import { confirmDialog } from './windows.js';
import { nextUid } from './picker.js';
import { choices, finished, reachOf, tagEnd, takes, writing } from './tags.js';

const COPIED = ['width', 'boxSizing', 'padding', 'borderWidth', 'borderStyle', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing'];
/** Where the character at this place of a textarea ends, measured on a hidden copy of its text. */
function placeOf(ta, at) {
  const style = getComputedStyle(ta);
  const mark = h('span', { text: '@' });
  const copy = h('div', { class: 'caret-copy', 'aria-hidden': 'true' }, ta.value.slice(0, at), mark);
  for (const p of COPIED) copy.style[p] = style[p];
  ta.parentElement.append(copy);
  const found = { x: mark.offsetLeft, top: mark.offsetTop - ta.scrollTop, bottom: mark.offsetTop + mark.offsetHeight - ta.scrollTop };
  copy.remove();
  return found;
}
/** Under the caret's line, or above it where the window has no room below. */
function place(ta, list, at) {
  const p = placeOf(ta, at);
  list.style.width = Math.min(px(280), ta.offsetWidth) + 'px';
  list.style.left = ta.offsetLeft + Math.max(0, Math.min(p.x, ta.offsetWidth - list.offsetWidth)) + 'px';
  const room = (window.visualViewport ? window.visualViewport.height : innerHeight) - ta.getBoundingClientRect().top - p.bottom;
  const above = room < list.offsetHeight + 8 && ta.getBoundingClientRect().top + p.top > list.offsetHeight;
  list.style.top = ta.offsetTop + (above ? p.top - list.offsetHeight - 4 : p.bottom + 4) + 'px';
}
const row = (c) => [c.peer ? avatar(c.peer.handle, 's', c.peer.presence) : c.group || c.name === 'team' ? groupAv('s') : null,
  h('span', { class: 'opt-name', text: '@' + c.name }), h('span', { class: 'opt-sub', text: c.peer ? c.label || '' : c.sub })];

/** How many names the list holds, for screen readers: said when the number changes, not on every key. */
function tagCount() {
  const count = h('p', { class: 'sr-only', role: 'status' });
  return { count, counted(n) {
    const text = n ? plural(n, 'name', 'names') : '';
    if (count.textContent !== text) count.textContent = text;
  } };
}
/** The list of names for the tag being written. Its keys are read before the box's own. */
function tagList(ta, who) {
  const id = 'tg' + nextUid();
  // It scrolls, so the keyboard must be able to reach it; a press inside leaves the focus in the box.
  const list = h('div', { class: 'suggest tag-list', id, role: 'listbox', 'aria-label': 'Tags', tabindex: '0', hidden: true,
    onmousedown: (e) => e.preventDefault() });
  ta.setAttribute('aria-autocomplete', 'list');
  ta.setAttribute('aria-controls', id);
  let items = [];
  let cur = 0;
  let tag = null;
  const { count, counted } = tagCount();
  const hide = () => { list.hidden = true; ta.removeAttribute('aria-activedescendant'); counted(0); };
  const mark = () => {
    [...list.children].forEach((o, i) => o.setAttribute('aria-selected', String(i === cur)));
    ta.setAttribute('aria-activedescendant', id + '-' + cur);
    list.children[cur].scrollIntoView({ block: 'nearest' });
  };
  const take = (name) => {
    const end = tagEnd(ta.value, ta.selectionStart);
    const text = takes(name, ta.value.slice(end));
    hide();
    ta.setSelectionRange(tag.at, end);
    // insertText keeps the box's undo history and says input itself; setRangeText does neither.
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, tag.at, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    hide();
  };
  const show = (e) => {
    tag = state.tags && document.activeElement === ta ? writing(ta.value, ta.selectionStart) : null;
    // Only moved into a finished tag: Enter must not write over it.
    if (tag && e.type !== 'input' && finished(ta.value, ta.selectionStart, state)) tag = null;
    items = tag ? choices(tag.typed, Object.assign({ peers: state.peers, groups: state.groups }, who())) : [];
    if (!items.length) { hide(); return; }
    cur = 0;
    list.replaceChildren(...items.map((c, i) => h('div', { class: 'opt', role: 'option', id: id + '-' + i,
      onmousedown: (e) => { e.preventDefault(); take(c.name); } }, row(c))));
    list.hidden = false;
    counted(items.length);
    place(ta, list, tag.at);
    mark();
  };
  const step = { ArrowDown: 1, ArrowUp: -1 };
  ta.addEventListener('keydown', (e) => {
    if (list.hidden || e.isComposing || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (step[e.key]) { cur = (cur + step[e.key] + items.length) % items.length; mark(); }
    else if (e.key === 'Enter' || e.key === 'Tab') take(items[cur].name);
    else if (e.key === 'Escape') hide();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  });
  ta.addEventListener('input', show);
  ta.addEventListener('click', show);
  ta.addEventListener('keyup', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') show(e); });
  ta.addEventListener('blur', hide);
  return { list, count, hide };
}

function says(r) {
  if (r.everyone) {
    const { now, later, wake } = r.everyone;
    return 'Reaches ' + plural(now, 'session', 'sessions') + ' now, ' + later + ' when they return. Wakes ' + wake + '.';
  }
  if (!r.added.length) return '';
  const names = r.added.slice(0, 3).map(nameOf).join(', ') + (r.added.length > 3 ? ' and ' + (r.added.length - 3) + ' more' : '');
  return 'Tags add ' + plural(r.added.length, 'session', 'sessions') + ': ' + names + '.';
}
const NOBODY = { added: [], everyone: null, any: false };
let boxes = [];
onRedraw('people', () => { boxes = boxes.filter((b) => b.ta.isConnected); boxes.forEach((b) => b.paint()); });
/** who() says, for the box as it is now: { team, people, to, mode }. */
export function makeTags(ta, who) {
  const menu = tagList(ta, who);
  const line = h('p', { class: 'hint-l tag-line', role: 'status' });
  const reach = () => (state.tags ? reachOf(ta.value, Object.assign({ peers: state.peers, groups: state.groups, owner: state.owner }, who())) : NOBODY);
  const paint = () => {
    const text = says(reach());
    if (line.textContent !== text) line.textContent = text;
    // Empty, it stays for screen readers: a status that appears already filled can be missed.
    line.classList.toggle('sr-only', !text);
  };
  let asking = false;
  /** Once, with the numbers of now. A second press while the question is open asks nothing. */
  const ask = async () => {
    if (asking) return false;
    asking = true;
    const yes = await confirmDialog({ title: 'Send to everyone?', text: says(reach()), confirmLabel: 'Send to everyone' });
    asking = false;
    return yes;
  };
  boxes.push({ ta, paint });
  paint();
  return { list: menu.list, line: h('div', { class: 'tag-says' }, line, menu.count), hide: menu.hide, reach, paint, ask };
}
/** What the answer to a send or a reply adds about tags, as notices. */
export const answerNotes = (res) => [...(res.tagged ? ['Also sent to ' + res.tagged.map(nameOf).join(', ')] : []), ...(res.notes || [])];
