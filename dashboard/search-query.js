/* What the search page and the palette ask: the words that name a filter, the address, the request, the marked
   words. */
import { h } from './dom.js';
import { KINDS } from './format.js';

export const SINCE = { day: 86400000, week: 7 * 86400000, month: 30 * 86400000 };
export const PAGE_HITS = 20;
const NAMED = /(^|\s)(from|in|kind):@?(\S+)/gi;

/** Takes `from:`, `in:` and `kind:` words out of the text. Unless `finished`, a word at the end is still typed. */
export function takeFilters(text, finished) {
  const found = { kinds: [] };
  const rest = text.replace(NAMED, (all, lead, key, value, at) => {
    if (!finished && at + all.length === text.length) return all;
    if (key.toLowerCase() !== 'kind') found[key.toLowerCase() === 'from' ? 'from' : 'group'] = value;
    else if (KINDS.includes(value.toLowerCase())) found.kinds.push(value.toLowerCase());
    else return all;
    return lead;
  });
  return { ...found, rest: rest === text ? text : rest.replace(/ {2,}/g, ' ').replace(/^ /, '') };
}
/** The words to send: the last one counts as a beginning when it ends in two letters, so `m12` finds no `m120`. */
export function asWords(text) {
  const q = text.trim();
  if (!/[\p{L}\p{N}]/u.test(q)) return '';
  return /\p{L}{2}$/u.test(q) ? q + '*' : q;
}
/** What the address asks for; a value nobody knows is the default. */
export function readView(asked) {
  return {
    q: asked.q || '',
    kinds: KINDS.filter((k) => (asked.kinds || '').split(',').includes(k)),
    from: asked.from || '',
    group: (asked.group || '').replace(/^@/, ''),
    thread: /^[1-9]\d*$/.test(asked.thread || '') ? Number(asked.thread) : 0,
    since: Object.hasOwn(SINCE, asked.since || '') ? asked.since : '',
    current: asked.current === '1',
    sort: asked.sort === 'new' ? 'new' : '',
  };
}
/** The address's words for this view; a default is null and so left out. */
export const viewParams = (v) => ({ q: v.q.trim() || null, kinds: v.kinds.join(',') || null, from: v.from || null,
  group: v.group || null,
  thread: v.thread || null, since: v.since || null, current: v.current ? '1' : null, sort: v.sort || null });
/** Something to list without a word. `current` only narrows, and the broker lists nothing for it alone. */
export const filtered = (v) => !!(v.kinds.length || v.from || v.group || v.thread || v.since);
/** The request for one page of hits, or null when there is nothing to look for. */
export function searchPath(v, offset, now, limit = PAGE_HITS) {
  const q = asWords(v.q);
  if (!q && !filtered(v)) return null;
  const params = { q, kinds: v.kinds.join(','), sender: v.from, group: v.group, threadId: v.thread || '',
    since: v.since ? now - SINCE[v.since] : '', current: v.current ? '1' : '', sort: v.sort, limit, offset };
  return '/api/search?' + new URLSearchParams(Object.entries(params).filter(([key, value]) => key === 'q' ||
    value !== ''));
}
/** A snippet with its words as elements. A broker that does not page marks them with brackets. */
export function marked(snippet, old) {
  const marks = old ? /\[([^\]]+)\]/ : /\u0002([^\u0003]*)\u0003/;
  return String(snippet || '').split(marks).map((part, i) => (i % 2 ? h('mark', { text: part }) : part));
}
