/* The recipient picker: peers, live first, and optionally groups. */
import { h } from './dom.js';
import { onRedraw, state } from './state.js';
import { PRES_ORDER, PRES_WORD, handleApart, plural } from './format.js';
import { avatar, groupAv } from './people.js';

/* recipient picker: peers (live first) and, optionally, groups */
let uid = 0;
/** An importer cannot count it up. */
export function nextUid() { return ++uid; }
// The focused field whose list was opened before everybody had arrived, and has not been used since.
let early = null;
onRedraw('people', () => { if (early) early(); });
/** What the list offers for what is typed. */
function find(cfg, typed) {
  const q = typed.trim().toLowerCase();
  const ex = new Set(cfg.exclude());
  const ps = state.peers.filter((p) => !p.isOwner && !p.archived && !ex.has(p.handle)
    && (!q || (p.handle + ' ' + (p.display || '')).toLowerCase().includes(q)))
    .sort((a, b) => PRES_ORDER[a.presence] - PRES_ORDER[b.presence]).slice(0, cfg.groups ? 6 : 8).map((p) => ({ value: p.handle, peer: p }));
  const gs = cfg.groups ? state.groups.filter((g) => !ex.has('@' + g.name) && (!q || g.name.toLowerCase().includes(q.replace(/^@/, '')))).slice(0, 3)
    .map((g) => ({ value: '@' + g.name, group: g })) : [];
  return ps.concat(gs);
}
// The number first: it says how many a message reaches, and the end is what gets cut.
const groupLine = (g) => [g.description ? '' : 'Group', plural(g.members.length, 'member', 'members'), g.description].filter(Boolean).join(' \u00b7 ');
export function makePicker(cfg) {
  const id = 'pk' + (++uid);
  const input = h('input', { id: id + '-in', type: 'text', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': id + '-list',
    'aria-autocomplete': 'list', 'aria-label': cfg.label || null, placeholder: cfg.placeholder || 'Type a name', autocomplete: 'off', spellcheck: 'false' });
  const list = h('div', { class: 'suggest', id: id + '-list', role: 'listbox', 'aria-label': cfg.groups ? 'People and groups' : 'People', hidden: true });
  const wrap = h('div', { class: 'picker' }, h('div', { class: 'to-box' }, cfg.chips || null, input), list);
  let items = [];
  let cur = 0;
  const hide = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const pick = (v) => { early = null; input.value = ''; hide(); cfg.onPick(v); };
  const mark = () => {
    list.querySelectorAll('[role="option"]').forEach((o, i) => o.setAttribute('aria-selected', String(i === cur)));
    input.setAttribute('aria-activedescendant', id + '-o' + cur);
  };
  const show = () => {
    items = find(cfg, input.value); cur = 0;
    if (!items.length) { hide(); return; }
    list.replaceChildren(...items.map((it, i) => h('div', { class: 'opt', role: 'option', id: id + '-o' + i, 'aria-selected': String(i === 0),
      onmousedown: (e) => { e.preventDefault(); pick(it.value); } },
      it.peer
        ? [avatar(it.peer.handle, 's', it.peer.presence), h('span', { class: 'opt-name', text: it.peer.display || it.peer.handle }),
          h('span', { class: 'opt-sub', text: handleApart(it.peer) || PRES_WORD[it.peer.presence] })]
        : [groupAv('s'), h('span', { class: 'opt-name', text: it.group.name }),
          h('span', { class: 'opt-sub', text: groupLine(it.group) })])));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    mark();
  };
  const complete = () => !state.loading.peers && (!cfg.groups || state.groupsSeen);
  const again = () => { show(); if (complete()) early = null; };
  input.addEventListener('input', () => { early = null; cfg.onError(''); show(); });
  input.addEventListener('focus', () => { show(); early = input.value || complete() ? null : again; });
  input.addEventListener('blur', () => { early = null; hide(); });
  input.addEventListener('keydown', (e) => {
    early = null;
    const open = !list.hidden;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(); else { cur = (cur + 1) % items.length; mark(); } }
    else if (e.key === 'ArrowUp' && open) { e.preventDefault(); cur = (cur - 1 + items.length) % items.length; mark(); }
    else if ((e.key === 'Enter' || e.key === 'Tab' || e.key === ',') && input.value.trim()) {
      const typed = input.value.trim().toLowerCase();
      const ex = new Set(cfg.exclude());
      const exact = state.peers.find((p) => !p.isOwner && !ex.has(p.handle) && (p.handle.toLowerCase() === typed || (p.display || '').toLowerCase() === typed))
        || (cfg.groups ? state.groups.find((g) => !ex.has(g.name) && g.name.toLowerCase() === typed) : null);
      const choice = exact ? { value: exact.handle || exact.name } : (open && items[cur]);
      e.preventDefault();
      if (choice) pick(choice.value);
      else cfg.onError('No one is called "' + input.value.trim() + '".');
    } else if (e.key === 'Backspace' && !input.value && cfg.onBackspace) cfg.onBackspace();
    else if (e.key === 'Escape' && open) { e.stopPropagation(); hide(); }
  });
  return { el: wrap, input, hide };
}
