/* The message body formatter. Security: agent text only ever reaches the DOM through textContent / text nodes. */
import { group, session, thread } from './links.js';
import { h, icon } from './dom.js';
import { state } from './state.js';
import { TAG_RE, tagsIn } from './tags.js';
import { copyBtn, copyText } from './windows.js';

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|((?<![\w/.~-])(?:~|\.{1,2})?\/[\w.@+~-]+(?:\/[\w.@+~-]*)*|(?<![\w/.@-])[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z]\w{0,7})|(?<!\w)([mt]\d{1,9})(?!\w)/g;
/** Who a tag stands for on screen: a link to the session or group, bold for @team and @everyone, else null. */
function tagNode(name, written) {
  if (name === 'team' || name === 'everyone') return h('strong', { text: written });
  if (state.groups.some((g) => g.name === name)) return h('a', { class: 'tag', href: group(name), text: written });
  return state.peerMap.has(name) ? h('a', { class: 'tag', href: session(name), text: written }) : null;
}
/** Plain text with its tags marked; live holds the names the whole body tags, so code tags nobody. */
function tagged(text, live) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TAG_RE)) {
    const node = live.has(m[1].toLowerCase()) ? tagNode(m[1].toLowerCase(), m[0]) : null;
    if (!node) continue;
    out.push(text.slice(last, m.index), node);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out.filter((x) => x !== '');
}
export function inline(text, live = new Set()) {
  const out = [];
  let last = 0;
  INLINE.lastIndex = 0;
  let m;
  while ((m = INLINE.exec(text))) {
    let tok = m[0];
    if (m[3]) { // paths: do not swallow trailing punctuation
      const trimmed = tok.replace(/[.,;:)]+$/, '');
      if (trimmed.length !== tok.length) { INLINE.lastIndex -= tok.length - trimmed.length; tok = trimmed; }
      if (tok.length < 2) continue;
    }
    if (m.index > last) out.push(...tagged(text.slice(last, m.index), live));
    if (m[1]) out.push(h('code', { tip: 'Click to copy', text: tok.slice(1, -1) }));
    else if (m[2]) out.push(h('strong', null, tagged(tok.slice(2, -2), live)));
    else if (m[3]) out.push(h('code', { class: 'path', tip: 'Click to copy', text: tok }));
    else if (tok[0] === 'm') out.push(h('button', { type: 'button', class: 'ref', title: 'Open message ' + tok,
      onclick: () => openMessage(Number(tok.slice(1))), text: tok }));
    else out.push(h('a', { href: thread(Number(tok.slice(1))), class: 'ref', title: 'Open thread ' + tok, text: tok }));
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(...tagged(text.slice(last), live));
  return out;
}
/* A quoted line, as tags.js has it; "at least" (>=) is none. */
const QUOTE = /^ {0,3}>(?!=) ?/;
let boxSeq = 0;
/** Something with its copy button. Each has a key of its own: a repaint puts the focus back by it. */
function boxed(cls, what, text, node) {
  const copy = copyBtn(what, text);
  copy.dataset.k = 'copy:' + (++boxSeq);
  return h('div', { class: cls }, node, copy);
}
/** The lines of a code block from its fence at i on, without the fence's own indent, and where the block ends. */
function fenced(lines, i, pad, ticks) {
  const code = [];
  const ends = (ln) => ln.trim().length >= ticks && /^`+$/.test(ln.trim());
  for (i++; i < lines.length && !ends(lines[i]); i++) code.push(lines[i].slice(Math.min(pad, lines[i].search(/\S|$/))));
  return [code.join('\n'), i];
}
/** depth: how many quotes it stands in, where a tag reaches nobody. Past three the marks stay text: a line of thousands would overflow the stack. */
function blocks(lines, live, depth) {
  const box = h('div', { class: 'prose' });
  let para = [];
  let list = null;
  const flush = () => { if (para.length) { box.append(h('p', null, inline(para.join('\n'), live))); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const fence = /^(\s*)(`{3,})/.exec(ln);
    if (fence) {
      flush(); list = null;
      const [code, end] = fenced(lines, i, fence[1].length, fence[2].length);
      i = end;
      box.append(boxed('code-box', 'code', code, h('pre', { 'aria-label': 'Code block' }, h('code', { text: code }))));
      continue;
    }
    if (depth < 3 && QUOTE.test(ln)) {
      flush(); list = null;
      const said = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) said.push(lines[i].replace(QUOTE, ''));
      i--;
      box.append(boxed('quote-box', 'quote', said.join('\n'), h('blockquote', null, blocks(said, new Set(), depth + 1))));
      continue;
    }
    if (!ln.trim()) { flush(); list = null; continue; }
    const li = /^\s*([-*\u2022]|\d+[.)])\s+(.*)$/.exec(ln);
    if (li) {
      flush();
      const ordered = /\d/.test(li[1]);
      if (!list || list.ordered !== ordered) { list = { ordered, el: h(ordered ? 'ol' : 'ul') }; box.append(list.el); }
      list.el.append(h('li', null, inline(li[2], live)));
      continue;
    }
    const hd = /^#{1,4}\s+(.*)$/.exec(ln);
    if (hd) { flush(); list = null; box.append(h('p', { class: 'hd' }, inline(hd[1], live))); continue; }
    if (list && /^\s+\S/.test(ln)) { list.el.lastChild.append('\n', ...inline(ln.trim(), live)); continue; }
    list = null;
    para.push(ln);
  }
  flush();
  return box;
}
/** Code in a line copies on a click. No button: a message can hold eighty, each a stop for the keyboard, and button text cannot be selected. */
function copyCode(e) {
  const code = e.target.closest('code');
  if (!code || code.closest('pre') || e.detail > 1 || String(getSelection())) return;
  copyText(code.textContent, code.textContent.length > 60 ? 'code' : null);
}
function renderBody(text) {
  const live = new Set(state.tags ? tagsIn(String(text)) : []);
  const box = blocks(String(text).replace(/\r\n?/g, '\n').split('\n'), live, 0);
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
  const btn = h('button', { type: 'button', class: 'toggle-more', 'aria-expanded': 'false', 'aria-controls': id }, h('span', { text: 'Show more' }),
    icon('down', 'xs'));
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
