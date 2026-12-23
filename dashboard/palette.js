/* Search and commands. */
import { $, debounce, el, elsewhere, empty, h, icon, sk } from './dom.js';
import { state } from './state.js';
import { KINDS, PRES_ORDER, PRES_WORD, nameOf, plural, rel } from './format.js';
import { api } from './api.js';
import { closeLayer, openKeys, openLayer, toast } from './windows.js';
import { toggleTheme } from './looks.js';
import { group, session, thread, visit } from './links.js';
import { PLACES, goPlace, goView, openThread } from './jump.js';
import { loadUnasked, oldBroker, statusKnown } from './store.js';
import { openComposer } from './compose.js';

/* palette */
export const pal = { items: [], active: 0, mode: 'normal', hits: [], q: '', kinds: new Set(), current: false, found: [], foundFor: '' };
function markText(snippet) {
  const out = [];
  String(snippet || '').split(/(\[[^\]]*\])/).forEach((part) => {
    if (part.length > 2 && part[0] === '[' && part[part.length - 1] === ']') out.push(h('mark', { text: part.slice(1, -1) }));
    else if (part) out.push(part);
  });
  return out;
}
export function openPalette() {
  pal.mode = 'normal'; pal.q = '';
  el.palInput.value = '';
  buildPalette();
  palFilterVis();
  openLayer(el.palLayer, el.palInput);
  // Opened on what is known; a page that does not keep these fresh asks now.
  loadUnasked(['threads', 'groups'])?.then(repaint);
}
/** The same list again, from newer data: the typed text is the input's own, the chosen row is found by its title. */
function repaint() {
  if (pal.mode !== 'normal' || searching) return;
  const at = pal.items[pal.active] && pal.items[pal.active].title;
  buildPalette();
  const i = pal.items.findIndex((x) => x.title === at);
  if (i > 0) setPalActive(i, false);
}
function paletteItems(q) {
  const ql = q.trim().toLowerCase();
  const groups = [];
  if (ql) groups.push({ label: 'Messages', items: [{ icon: 'search', title: 'Search messages for \u201c' + q.trim() + '\u201d',
    sub: 'Full text, across every thread', run: () => runSearch(q.trim()), keep: true }] });
  const seen = new Set();
  const all = [];
  state.threads.forEach((t) => { seen.add(t.threadId); all.push({ id: t.threadId, name: t.name, first: t.first, lastAt: t.lastAt }); });
  if (state.inbox) {
    state.inbox.threads.forEach((t) => {
      if (seen.has(t.threadId)) return;
      const k = state.index.get(t.threadId);
      const m = (t.messages || [])[0];
      seen.add(t.threadId);
      all.push({ id: t.threadId, name: k && k.name, first: k ? k.first : (m ? m.firstLine : ''), lastAt: m ? m.createdAt : 0 });
    });
  }
  const th = all.filter((t) => !ql || (t.name || '').toLowerCase().includes(ql) || (t.first || '').toLowerCase().includes(ql) || ('t' + t.id) === ql);
  // What the broker found over the whole history, after the loaded matches.
  if (ql && pal.foundFor === ql) for (const t of pal.found) if (!th.some((x) => x.id === t.threadId)) th.push({ id: t.threadId, name: t.name, first: t.first,
    lastAt: t.lastAt });
  if (th.length) groups.push({ label: 'Threads', items: th.slice(0, ql ? 6 : 5)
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
    { icon: 'plus', title: 'New message', right: 'c', run: () => openComposer() },
    { icon: 'inbox', title: 'Waiting on you', right: 'g w', run: () => goView('waiting') },
    { icon: 'message', title: 'All threads', right: 'g a', run: () => goView('all') },
    ...PLACES.map((x) => ({ icon: x.icon, title: 'Go to ' + x.label, right: x.key ? 'g ' + x.key : '', href: x.at(), run: () => goPlace(x) })),
    { icon: state.themeDark ? 'sun' : 'moon', title: 'Switch theme', run: toggleTheme },
    { icon: 'keyboard', title: 'Keyboard shortcuts', right: '?', run: () => setTimeout(openKeys, 270) },
  ].filter((a) => !ql || a.title.toLowerCase().includes(ql));
  if (acts.length) groups.push({ label: 'Actions', items: acts });
  return groups;
}
export function buildPalette() {
  let groups;
  if (pal.mode === 'hits') {
    groups = pal.hits.length ? [{ label: pal.q ? 'Messages matching \u201c' + pal.q + '\u201d' : 'Messages: ' + [...pal.kinds].join(', '),
      items: pal.hits.map((hit) => ({ icon: 'message', title: hit.firstLine || '(no subject)', snippet: hit.snippet,
        right: nameOf(hit.sender) + ' \u00b7 ' + rel(hit.createdAt),
        href: thread(hit.threadId, hit.id), run: () => openThread(hit.threadId, { msg: hit.id }) })) }] : [];
  } else groups = paletteItems(el.palInput.value);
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
          h('span', { class: 'pal-t' }, h('b', { title: it.title, text: it.title }),
            it.snippet ? h('small', null, markText(it.snippet)) : (it.sub ? h('small', { text: it.sub }) : null)),
          it.right ? h('span', { class: 'pal-r', text: it.right }) : null);
      })));
  }
  if (!pal.items.length) parts.push(empty('search', pal.mode === 'hits' ? 'No messages match' : 'No results',
    pal.mode === 'hits' ? 'Try fewer or different words.' : 'Try a person, a thread subject or a command.'));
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
  if (it.keep) { it.run(); return; }
  closeLayer(el.palLayer);
  setTimeout(it.run || (() => visit(it.href)), 0);
}
export const findThreads = debounce(async () => {
  const ql = el.palInput.value.trim().toLowerCase();
  if (!ql) return;
  await statusKnown;
  if (oldBroker()) return; // an old broker ignores the text and would answer with any thread
  try {
    const found = await api('/api/threads?limit=6&text=' + encodeURIComponent(ql));
    if (pal.mode !== 'normal' || el.palInput.value.trim().toLowerCase() !== ql) return;
    pal.found = found; pal.foundFor = ql;
    repaint();
  } catch (_) { /* the loaded matches stay */ }
}, 150);
/** Filters apply to searches: shown once there is text to search for or results on screen. */
export function palFilterVis() { el.palFilters.hidden = !(pal.mode === 'hits' || el.palInput.value.trim()); }
const paintKinds = () => el.palFilters.querySelectorAll('[data-k]')
  .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === '__cur' ? pal.current : pal.kinds.has(b.dataset.k))));
export function buildPalFilters() {
  const change = () => { paintKinds(); if (pal.mode === 'hits') runSearch(el.palInput.value.trim()); };
  el.palFilters.replaceChildren(
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Kinds' },
      KINDS.map((k) => h('button', { type: 'button', class: 'chip', 'data-k': k, 'aria-pressed': 'false', onclick: () => {
        if (pal.kinds.has(k)) pal.kinds.delete(k); else pal.kinds.add(k);
        change();
      } }, k))),
    h('button', { type: 'button', class: 'chip cur', 'data-k': '__cur', 'aria-pressed': 'false', title: 'Hide decisions that were replaced', onclick: () => {
      pal.current = !pal.current;
      change();
    } }, 'Current decisions only'),
    h('span', { class: 'f-hint' }, 'Tip: from:name limits to one sender'));
}
/** The palette on the hits of these kinds, without a word to search for. */
export function openKinds(kinds) {
  openPalette();
  pal.kinds = new Set(kinds);
  buildPalFilters();
  paintKinds();
  runSearch('');
}
// A search under way has its skeleton in the list.
let searching = false;
async function runSearch(raw) {
  if (!raw && !pal.kinds.size) return;
  searching = true;
  let q = raw;
  let sender = '';
  const fm = /(?:^|\s)from:(\S+)/i.exec(q);
  if (fm) { sender = fm[1]; q = q.replace(fm[0], ' ').trim(); }
  el.palList.replaceChildren(h('div', { class: 'sk-row' }, sk('60%', '14px'), sk('80%', '12px')));
  try {
    const qs = '&limit=20' + (pal.kinds.size ? '&kinds=' + [...pal.kinds].join(',') : '') + (sender ? '&sender=' + encodeURIComponent(sender) : '')
      + (pal.current ? '&current=1' : '');
    const data = q || pal.kinds.size ? await api('/api/search?q=' + encodeURIComponent(q) + qs) : { hits: [] };
    if (el.palInput.value.trim() !== raw) return;
    pal.mode = 'hits'; pal.hits = data.hits || []; pal.q = q || raw;
    buildPalette();
    palFilterVis();
  } catch (e) { toast(e.message, 'err'); buildPalette(); } finally { searching = false; }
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
