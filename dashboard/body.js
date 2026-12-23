/* The message body formatter. Security: agent text only ever reaches the DOM through textContent / text nodes. */
import { h, icon } from './dom.js';

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|((?<![\w/.~-])(?:~|\.{1,2})?\/[\w.@+~-]+(?:\/[\w.@+~-]*)*|(?<![\w/.@-])[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z]\w{0,7})|(?<!\w)([mt]\d{1,9})(?!\w)/g;
export function inline(text) {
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
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(h('code', { text: tok.slice(1, -1) }));
    else if (m[2]) out.push(h('strong', { text: tok.slice(2, -2) }));
    else if (m[3]) out.push(h('code', { class: 'path', text: tok }));
    else if (tok[0] === 'm') out.push(h('button', { type: 'button', class: 'ref', title: 'Open message ' + tok,
      onclick: () => openMessage(Number(tok.slice(1))), text: tok }));
    else out.push(h('button', { type: 'button', class: 'ref', title: 'Open thread ' + tok, onclick: () => openThread(Number(tok.slice(1))), text: tok }));
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
function renderBody(text) {
  const box = h('div', { class: 'prose' });
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let para = [];
  let list = null;
  const flush = () => { if (para.length) { box.append(h('p', null, inline(para.join('\n')))); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^\s*```/.test(ln)) {
      flush(); list = null;
      const code = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      box.append(h('pre', { 'aria-label': 'Code block' }, h('code', { text: code.join('\n') })));
      continue;
    }
    if (!ln.trim()) { flush(); list = null; continue; }
    const li = /^\s*([-*\u2022]|\d+[.)])\s+(.*)$/.exec(ln);
    if (li) {
      flush();
      const ordered = /\d/.test(li[1]);
      if (!list || list.ordered !== ordered) { list = { ordered, el: h(ordered ? 'ol' : 'ul') }; box.append(list.el); }
      list.el.append(h('li', null, inline(li[2])));
      continue;
    }
    const hd = /^#{1,4}\s+(.*)$/.exec(ln);
    if (hd) { flush(); list = null; box.append(h('p', { class: 'hd' }, inline(hd[1]))); continue; }
    if (list && /^\s+\S/.test(ln)) { list.el.lastChild.append('\n', ...inline(ln.trim())); continue; }
    list = null;
    para.push(ln);
  }
  flush();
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
let openThread;
/** Where the m and t links of a body lead: handed in, since the thread view uses this module. */
export function linkRefs(message, thread) { openMessage = message; openThread = thread; }
