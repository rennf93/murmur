/* Reads message text into a plain tree, without a DOM: body.js draws it as nodes. A piece of text in it is a string. */
import { TAG_RE, tagsIn } from './tags.js';

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|((?<![\w/.~-])(?:~|\.{1,2})?\/[\w.@+~-]+(?:\/[\w.@+~-]*)*|(?<![\w/.@-])[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z]\w{0,7})|(?<!\w)([mt]\d{1,9})(?!\w)/g;
/* A quoted line, as tags.js has it; "at least" (>=) is none. */
const QUOTE = /^ {0,3}>(?!=) ?/;

/** Plain text with its tags marked; live holds the names the whole text tags, so code tags nobody. */
function tagged(text, live, out) {
  let last = 0;
  for (const m of text.matchAll(TAG_RE)) {
    const name = m[1].toLowerCase();
    if (!live.has(name)) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ type: 'tag', name, text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
/** A loop, since /[.,;:)]+$/ takes seconds on a long run of dots inside a path. */
function withoutPunctuation(path) {
  let end = path.length;
  while ('.,;:)'.includes(path[end - 1] || ' ')) end--;
  return path.slice(0, end);
}
/** What one line or paragraph holds, added to out: pushed one by one, a long one would overflow the stack as arguments. */
export function inline(text, live = new Set(), out = []) {
  let last = 0;
  INLINE.lastIndex = 0;
  let m;
  while ((m = INLINE.exec(text))) {
    let tok = m[0];
    if (m[3]) { // paths: do not swallow trailing punctuation
      const trimmed = withoutPunctuation(tok);
      if (trimmed.length !== tok.length) { INLINE.lastIndex -= tok.length - trimmed.length; tok = trimmed; }
      if (tok.length < 2) continue;
    }
    // tagged() does not touch INLINE, so its place is kept.
    if (m.index > last) tagged(text.slice(last, m.index), live, out);
    if (m[1]) out.push({ type: 'code', text: tok.slice(1, -1) });
    else if (m[2]) out.push({ type: 'strong', kids: tagged(tok.slice(2, -2), live, []) });
    else if (m[3]) out.push({ type: 'path', text: tok });
    else out.push({ type: tok[0] === 'm' ? 'message' : 'thread', id: Number(tok.slice(1)), text: tok });
    last = m.index + tok.length;
  }
  if (last < text.length) tagged(text.slice(last), live, out);
  return out;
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
  const out = [];
  let para = [];
  let list = null;
  const flush = () => { if (para.length) { out.push({ type: 'p', kids: inline(para.join('\n'), live) }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const fence = /^(\s*)(`{3,})/.exec(ln);
    if (fence) {
      flush(); list = null;
      const [code, end] = fenced(lines, i, fence[1].length, fence[2].length);
      i = end;
      out.push({ type: 'code', info: ln.slice(fence[0].length).trim(), text: code });
      continue;
    }
    if (depth < 3 && QUOTE.test(ln)) {
      flush(); list = null;
      const said = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) said.push(lines[i].replace(QUOTE, ''));
      i--;
      out.push({ type: 'quote', text: said.join('\n'), blocks: blocks(said, new Set(), depth + 1) });
      continue;
    }
    if (!ln.trim()) { flush(); list = null; continue; }
    const li = /^\s*([-*\u2022]|(\d+)[.)])\s+(.*)$/.exec(ln);
    if (li) {
      flush();
      const ordered = li[2] !== undefined;
      if (!list || list.ordered !== ordered) { list = { type: 'list', ordered, items: [] }; out.push(list); }
      list.items.push(ordered ? { value: li[2], kids: inline(li[3], live) } : { kids: inline(li[3], live) });
      continue;
    }
    const hd = /^#{1,4}\s+(.*)$/.exec(ln);
    if (hd) { flush(); list = null; out.push({ type: 'hd', kids: inline(hd[1], live) }); continue; }
    if (list && /^\s+\S/.test(ln)) {
      const { kids } = list.items[list.items.length - 1];
      kids.push('\n');
      inline(ln.trim(), live, kids);
      continue;
    }
    list = null;
    para.push(ln);
  }
  flush();
  return out;
}
/**
 * The blocks of a text. names: the sessions and groups a tag may stand for, besides team and everyone; without it, no tags.
 * p, hd: { kids }. list: { ordered, items: [{ value?, kids }] }, value the number as written. quote: { text, blocks }.
 * code: { info, text }, info what stands after the fence.
 * In kids, besides strings: code, path: { text }. strong: { kids }. message, thread: { id, text }. tag: { name, text }.
 */
export function read(text, names) {
  const all = String(text);
  const live = new Set(names ? tagsIn(all).filter((n) => n === 'team' || n === 'everyone' || names.has(n)) : []);
  return blocks(all.replace(/\r\n?/g, '\n').split('\n'), live, 0);
}
