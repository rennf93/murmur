/* The message body formatter. Security: agent text only ever reaches the DOM through textContent / text nodes. */
import { group, session, thread } from './links.js';
import { h, icon } from './dom.js';
import { inline as readInline, read } from './prose.js';
import { state } from './state.js';
import { copyBtn, copyText } from './windows.js';

/** Who a tag stands for on screen: a link to the session or group, bold for @team and @everyone. */
function tagNode({ name, text }) {
  if (name === 'team' || name === 'everyone') return h('strong', { text });
  return h('a', { class: 'tag', href: state.groups.some((g) => g.name === name) ? group(name) : session(name), text });
}
/** One piece of a line, as prose.js has it. */
function drawn(part) {
  if (typeof part === 'string') return part;
  const { type, id, text } = part;
  if (type === 'code') return h('code', { tip: 'Click to copy', text });
  if (type === 'strong') return h('strong', null, part.kids.map(drawn));
  if (type === 'path') return h('code', { class: 'path', tip: 'Click to copy', text });
  if (type === 'message') return h('button', { type: 'button', class: 'ref', tip: 'Open it in its thread', onclick: () => openMessage(id), text });
  if (type === 'thread') return h('a', { href: thread(id), class: 'ref', tip: 'Open that thread', text });
  return tagNode(part);
}
export function inline(text) {
  return readInline(text).map(drawn);
}
let boxSeq = 0;
/** Something with its copy button. Each has a key of its own: a repaint puts the focus back by it. */
function boxed(cls, what, text, node) {
  const copy = copyBtn(what, text);
  copy.dataset.k = 'copy:' + (++boxSeq);
  return h('div', { class: cls }, node, copy);
}
function block(b) {
  if (b.type === 'code') return boxed('code-box', 'code', b.text, h('pre', { 'aria-label': 'Code block' }, h('code', { text: b.text })));
  if (b.type === 'quote') return boxed('quote-box', 'quote', b.text, h('blockquote', null, blocks(b.blocks)));
  if (b.type === 'list') return h(b.ordered ? 'ol' : 'ul', null, b.items.map((li) => h('li', { value: li.value }, li.kids.map(drawn))));
  return h('p', { class: b.type === 'hd' ? 'hd' : null }, b.kids.map(drawn));
}
function blocks(tree) {
  const box = h('div', { class: 'prose' });
  for (const b of tree) box.append(block(b));
  return box;
}
/** Code in a line copies on a click. No button: a message can hold eighty, each a stop for the keyboard, and button text cannot be selected. */
function copyCode(e) {
  const code = e.target.closest('code');
  if (!code || code.closest('pre') || e.detail > 1 || String(getSelection())) return;
  copyText(code.textContent, code.textContent.length > 60 ? 'code' : null);
}
export function renderBody(text) {
  const names = state.tags ? new Set([...state.groups.map((g) => g.name), ...state.peerMap.keys()]) : null;
  const box = blocks(read(text, names));
  box.addEventListener('click', copyCode);
  return box;
}
let bodySeq = 0;
export function bodyBlock(text) {
  const prose = renderBody(text);
  if (text.length <= 900) return h('div', { class: 'body-wrap' }, prose);
  const id = 'body-' + (++bodySeq);
  prose.id = id;
  const wrap = h('div', { class: 'body-wrap collapsed' }, prose);
  const btn = h('button', { type: 'button', class: 'toggle-more', tip: 'Show or hide the rest of it', 'aria-expanded': 'false', 'aria-controls': id },
    h('span', { text: 'Show more' }), icon('down', 'xs'));
  btn.addEventListener('click', () => {
    const open = wrap.classList.toggle('collapsed') === false;
    btn.setAttribute('aria-expanded', String(open));
    btn.firstChild.textContent = open ? 'Show less' : 'Show more';
  });
  wrap.append(btn);
  return wrap;
}
let openMessage;
/** Where the m references of a body lead: handed in, since the thread view uses this module. */
export function linkRefs(message) { openMessage = message; }
