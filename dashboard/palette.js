/* Search and commands. */
import { GO, KEY } from './keymap.js';
import { $, debounce, el, elsewhere, empty, h, icon } from './dom.js';
import { state } from './state.js';
import { KINDS, PRES_ORDER, PRES_WORD, nameOf, plural, rel } from './format.js';
import { api } from './api.js';
import { closeLayer, openKeys, openLayer, toast } from './windows.js';
import { toggleTheme } from './looks.js';
import { ROOT, group, session, thread, visit, withAsked } from './links.js';
import { PLACES, goPlace, goView, openThread } from './jump.js';
import { loadUnasked, oldBroker, statusKnown } from './store.js';
import { openComposer } from './compose.js';
import { PAGE_HITS, marked, searchPath, takeFilters, viewParams } from './search-query.js';
import { givenName } from './thread-name.js';

/* palette */
export const pal = { items: [], active: 0, kinds: new Set(), current: false, found: [], foundFor: '', hits: [], hitsFor: '', old: false };
const SHOWN = 4;
export function openPalette() {
  el.palInput.value = '';
  // Each opening starts without filters; openKinds sets its own after.
  Object.assign(pal, { kinds: new Set(), current: false, hitsFor: '' });
  paintKinds();
  buildPalette();
  palFilterVis();
  openLayer(el.palLayer, el.palInput);
  // Opened on what is known; a page that does not keep these fresh asks now.
  loadUnasked(['threads', 'groups'])?.then(repaint);
}
/** The same list again, from newer data. A row moved to is found by its title, and so is the first one once something is
    typed: what arrives late never changes what Enter opens. */
function repaint() {
  const at = pal.active > 0 || el.palInput.value.trim() ? pal.items[pal.active]?.title : null;
  buildPalette();
  const i = pal.items.findIndex((x) => x.title === at);
  if (i > 0) setPalActive(i, false);
}
/** What is typed and chosen here, as the search page takes it. */
function asked() {
  const typed = takeFilters(el.palInput.value, true);
  return { q: typed.rest.trim(), kinds: KINDS.filter((k) => pal.kinds.has(k) || typed.kinds.includes(k)), from: typed.from || '',
    group: typed.group || '', thread: 0, since: '', current: pal.current, sort: '' };
}
const hitsPath = (v) => searchPath(v, 0, 0, v.q ? SHOWN : PAGE_HITS);
const hitItem = (hit) => ({ icon: 'message', title: hit.firstLine || '(no subject)', snippet: hit.snippet,
  right: nameOf(hit.sender) + ' \u00b7 ' + rel(hit.createdAt), href: thread(hit.threadId, hit.id),
  run: () => openThread(hit.threadId, { msg: hit.id }) });
/** The hits of this request and the way to all of them. */
function messageGroups(v, others) {
  const path = hitsPath(v);
  if (!path) return others;
  const hits = pal.hitsFor === path && pal.hits.length ? [{ label: 'Messages', items: pal.hits.map(hitItem) }] : [];
  const title = v.q ? 'See all results for \u201c' + v.q + '\u201d' : 'See all results';
  const sub = v.q && pal.hitsFor === path && !pal.hits.length ? 'No message has these words' : null;
  const all = { label: 'Search', items: [{ icon: 'search', title, sub, href: withAsked(ROOT + 'search', viewParams(v)) }] };
  return [...others, ...hits, all];
}
function paletteItems(v) {
  const ql = v.q.toLowerCase();
  // Kinds and no word: only the messages are asked for.
  if (!ql && hitsPath(v)) return messageGroups(v, []);
  const groups = [];
  const seen = new Set();
  const all = [];
  state.threads.forEach((t) => { seen.add(t.threadId); all.push({ id: t.threadId, name: givenName(t), topic: t.name, first: t.first, lastAt: t.lastAt }); });
  if (state.inbox) {
    state.inbox.threads.forEach((t) => {
      if (seen.has(t.threadId)) return;
      const k = state.index.get(t.threadId);
      const m = (t.messages || [])[0];
      seen.add(t.threadId);
      all.push({ id: t.threadId, name: givenName(k), topic: k && k.name, first: k ? k.first : (m ? m.firstLine : ''), lastAt: m ? m.createdAt : 0 });
    });
  }
  const has = (text) => (text || '').toLowerCase().includes(ql);
  const th = all.filter((t) => !ql || has(t.name) || has(t.topic) || has(t.first) || ('t' + t.id) === ql);
  // What the broker found over the whole history, after the loaded matches.
  if (ql && pal.foundFor === ql) for (const t of pal.found) if (!th.some((x) => x.id === t.threadId)) th.push({ id: t.threadId,
    name: givenName(t), first: t.first, lastAt: t.lastAt });
  if (th.length) groups.push({ label: 'Threads', items: th.slice(0, ql ? 4 : 5)
    .map((t) => ({ icon: 'message', title: t.name || t.first || '(no subject)', right: t.lastAt ? rel(t.lastAt) : '',
      href: thread(t.id), run: () => openThread(t.id) })) });
  const gs = ql ? state.groups.filter((g) => g.name.toLowerCase().includes(ql.replace(/^@/, ''))).slice(0, 6) : [];
  if (gs.length) groups.push({ label: 'Groups', items: gs.map((g) => ({ icon: 'users', title: '@' + g.name,
    right: plural(g.members.length, 'member', 'members'), href: group(g.name) })) });
  const ppl = state.peers.filter((p) => !p.isOwner && (!ql || (p.handle + ' ' + (p.display || '')).toLowerCase().includes(ql)))
    .sort((a, b) => PRES_ORDER[a.presence] - PRES_ORDER[b.presence]).slice(0, ql ? 6 : 4);
  if (ppl.length) groups.push({ label: 'People', items: ppl.map((p) => ({ icon: 'users', title: p.display || p.handle, sub: p.display ? p.handle : null,
    right: PRES_WORD[p.presence], href: session(p.handle) })) });
  const acts = [
    { icon: 'plus', title: 'New message', right: KEY.compose, run: () => openComposer() },
    { icon: 'inbox', title: 'Waiting on you', right: KEY.go + ' ' + GO.waiting, run: () => goView('waiting') },
    { icon: 'message', title: 'All threads', right: KEY.go + ' ' + GO.all, run: () => goView('all') },
    ...PLACES.filter((x) => x.here?.() !== false).map((x) => ({ icon: x.icon, title: 'Go to ' + x.label, right: x.key ? KEY.go + ' ' + x.key : '',
      href: x.at(), run: () => goPlace(x) })),
    { icon: state.themeDark ? 'sun' : 'moon', title: 'Switch theme', run: toggleTheme },
    { icon: 'keyboard', title: 'Keyboard shortcuts', right: KEY.help, run: () => setTimeout(openKeys, 270) },
  ].filter((a) => !ql || a.title.toLowerCase().includes(ql));
  const actions = acts.length ? [{ label: 'Actions', items: acts }] : [];
  return [...messageGroups(v, groups), ...actions];
}
export function buildPalette() {
  const groups = paletteItems(asked());
  pal.items = [];
  const parts = [];
  let gi = 0;
  for (const g of groups) {
    const gid = 'pal-g' + (gi++);
    parts.push(h('div', { class: 'pal-group', role: 'group', 'aria-labelledby': gid },
      h('div', { class: 'pal-label', id: gid, text: g.label }),
      g.items.map((it) => {
        const idx = pal.items.length;
        pal.items.push(it);
        return h(it.href ? 'a' : 'div', { href: it.href || null, class: 'pal-item', role: 'option', id: 'pal-opt-' + idx, 'aria-selected': 'false',
          'data-i': idx, tabindex: it.href ? '-1' : null, onmousedown: (e) => e.preventDefault(),
          onmousemove: () => { if (pal.active !== idx) setPalActive(idx, false); },
          onclick: (e) => { if (elsewhere(e)) return; e.preventDefault(); runPalItem(idx); } },
          h('span', { class: 'pal-ic' }, icon(it.icon, 's')),
          h('span', { class: 'pal-t' }, h('b', { text: it.title }),
            it.snippet ? h('small', null, marked(it.snippet, pal.old)) : (it.sub ? h('small', { text: it.sub }) : null)),
          it.right ? h('span', { class: 'pal-r', text: it.right }) : null);
      })));
  }
  if (!pal.items.length) parts.push(empty('search', 'No results', 'Try a person, a thread subject or a command.'));
  el.palList.replaceChildren(...parts);
  // A listbox needs options; with none, the empty message is plain content.
  el.palList.setAttribute('role', pal.items.length ? 'listbox' : 'presentation');
  el.palInput.setAttribute('aria-expanded', pal.items.length ? 'true' : 'false');
  pal.active = 0;
  setPalActive(0, false);
}
function setPalActive(i, scroll) {
  if (!pal.items.length) { el.palInput.removeAttribute('aria-activedescendant'); return; }
  i = Math.max(0, Math.min(pal.items.length - 1, i));
  pal.active = i;
  el.palList.querySelectorAll('[role="option"]').forEach((o) => o.setAttribute('aria-selected', String(Number(o.dataset.i) === i)));
  el.palInput.setAttribute('aria-activedescendant', 'pal-opt-' + i);
  if (scroll) { const n = $('#pal-opt-' + i, el.palList); if (n) n.scrollIntoView({ block: 'nearest' }); }
}
function runPalItem(i) {
  const it = pal.items[i];
  if (!it) return;
  closeLayer(el.palLayer);
  setTimeout(it.run || (() => visit(it.href)), 0);
}
/** While typing: threads by name over the whole history, and the first messages that have the words. */
export const findThreads = debounce(() => Promise.all([moreThreads(), findHits()]), 200);
async function moreThreads() {
  const ql = asked().q.toLowerCase();
  if (!ql) return;
  await statusKnown;
  if (oldBroker()) return; // an old broker ignores the text and would answer with any thread
  try {
    const found = await api('/api/threads?limit=6&text=' + encodeURIComponent(ql));
    if (asked().q.toLowerCase() !== ql) return;
    pal.found = found; pal.foundFor = ql;
    repaint();
  } catch (_) { /* the loaded matches stay */ }
}
async function findHits() {
  const path = hitsPath(asked());
  if (!path || path === pal.hitsFor) return;
  try {
    const data = await api(path);
    if (hitsPath(asked()) !== path) return;
    pal.hits = data.hits; pal.hitsFor = path; pal.old = data.total === undefined;
    repaint();
  } catch (e) { toast(e.message, 'err'); }
}
/** Filters apply to messages: shown once there is something to look for. */
export function palFilterVis() { el.palFilters.hidden = !(el.palInput.value.trim() || pal.kinds.size); }
const paintKinds = () => el.palFilters.querySelectorAll('[data-k]')
  .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === '__cur' ? pal.current : pal.kinds.has(b.dataset.k))));
export function buildPalFilters() {
  const change = () => { paintKinds(); palFilterVis(); buildPalette(); return findHits(); };
  el.palFilters.replaceChildren(
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Kinds' },
      KINDS.map((k) => h('button', { type: 'button', class: 'chip', 'data-k': k, 'aria-pressed': 'false', tip: 'Show only messages of this kind',
        onclick: () => {
        if (pal.kinds.has(k)) pal.kinds.delete(k); else pal.kinds.add(k);
        change();
      } }, k))),
    h('button', { type: 'button', class: 'chip cur', 'data-k': '__cur', 'aria-pressed': 'false', tip: 'Hide decisions that were replaced', onclick: () => {
      pal.current = !pal.current;
      change();
    } }, 'Current decisions only'),
    h('span', { class: 'f-hint' }, 'Tip: from:name, in:group and kind:question narrow it'));
}
/** The palette on the messages of these kinds, without a word to search for. */
export function openKinds(kinds) {
  openPalette();
  pal.kinds = new Set(kinds);
  paintKinds();
  palFilterVis();
  buildPalette();
  return findHits();
}
export function palKeys(e) {
  if (e.key === 'ArrowDown') { e.preventDefault(); setPalActive(pal.active + 1, true); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setPalActive(pal.active - 1, true); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const it = pal.items[pal.active];
    if ((e.metaKey || e.ctrlKey) && it && it.href) window.open(it.href, '_blank', 'noopener');
    else runPalItem(pal.active);
  }
}
