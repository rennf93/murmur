/* What a group is for: the lines under its name on its page, and the fields for them in its settings. */
import { elsewhere, h } from './dom.js';
import { redraw } from './state.js';
import { here, once, toast } from './windows.js';
import { hand } from './handover.js';
import { groupCall } from './store.js';
import { LINE, NOTE, OLD, groupOf, href } from './rows.js';

/** The note, folded after two lines where it is longer. */
function noteLines(text) {
  const words = h('p', { id: 'group-note', class: 'two-lines', text });
  const all = h('button', { type: 'button', class: 'toggle-more', tip: 'Show or hide the rest of it', 'aria-expanded': 'false',
    'aria-controls': 'group-note', hidden: true, text: 'Show all', onclick: () => {
      const open = words.classList.contains('two-lines');
      words.classList.toggle('two-lines', !open);
      all.setAttribute('aria-expanded', String(open));
      all.textContent = open ? 'Show less' : 'Show all';
    } });
  new ResizeObserver(() => { if (words.classList.contains('two-lines')) all.hidden = words.scrollHeight <= words.clientHeight + 1; }).observe(words);
  return h('div', { class: 'slip' }, h('b', { text: 'Note to members' }), h('div', null, words, all));
}
/** Under the group's name. Without a description a link leads to its field. */
export function aboutHead(g) {
  return [
    g.description ? h('p', { class: 'group-for', text: g.description })
      : h('p', { class: 'group-for' }, h('a', { class: 'who-link', href: href(g.name, 'settings'), 'data-k': 'describe',
        tip: 'Say in one line what it is for', onclick: (e) => {
          if (elsewhere(e)) return;
          const field = document.querySelector('#group-for');
          if (field) { e.preventDefault(); field.focus(); } else hand({ describe: true });
        }, text: 'Add a description' })),
    g.note ? noteLines(g.note) : null,
  ];
}

const FIELDS = ['description', 'note'];
/** The section in the settings: { el, refresh }. What is being typed stays through a refresh; the rest follows the broker. */
export function aboutSection(at, stale) {
  const description = h('input', { type: 'text', id: 'group-for', maxlength: String(LINE), autocomplete: 'off', disabled: stale });
  const note = h('textarea', { id: 'group-says', class: 'sm', maxlength: String(NOTE), rows: '3', disabled: stale });
  const inputs = { description, note };
  const err = h('p', { class: 'err', role: 'alert' });
  const kept = () => { const g = groupOf(at.name) || {}; return { description: g.description ?? '', note: g.note ?? '' }; };
  let shown = { description: '', note: '' };
  const changed = () => FIELDS.filter((k) => inputs[k].value.trim() !== kept()[k]);
  const paint = () => { save.disabled = stale || !changed().length; };
  const refresh = () => {
    const now = kept();
    for (const k of FIELDS) if (inputs[k].value === shown[k]) inputs[k].value = now[k];
    shown = now;
    paint();
  };
  const store = once(async () => {
    const name = at.name;
    const what = Object.fromEntries(changed().map((k) => [k, inputs[k].value.trim() || null]));
    if (stale || !Object.keys(what).length) return;
    save.disabled = true;
    err.textContent = '';
    try {
      await groupCall('about', name, null, what);
      toast('Saved what @' + name + ' is for');
      // As the broker keeps it, unless more was typed meanwhile: a field left with spaces around it would never follow again.
      for (const [k, v] of Object.entries(what)) if (inputs[k].value.trim() === (v ?? '')) inputs[k].value = v ?? '';
      refresh();
      redraw('page');
    } catch (e) {
      const said = e.message.startsWith('action must be') ? OLD : e.message;
      if (here(save)) err.textContent = said; else toast('Could not save what @' + name + ' is for: ' + said, 'err');
      paint();
    }
  });
  const save = h('button', { type: 'submit', class: 'btn btn-outline btn-s', disabled: true, tip: 'Keep both', text: 'Save' });
  for (const k of FIELDS) inputs[k].addEventListener('input', () => { err.textContent = ''; paint(); });
  const field = (k, label, says) => h('div', { class: 'field' }, h('label', { for: inputs[k].id, text: label }), inputs[k],
    h('p', { class: 'muted', text: says }));
  const el = h('form', { class: 'group-about', onsubmit: (e) => { e.preventDefault(); store(); } },
    field('description', 'Description', 'One line. Members read it beside the group\u2019s name when they start.'),
    field('note', 'Note to members', 'What each of them should know or keep to. They get it when they start, and once after you change it.'),
    err, h('div', { class: 'about-acts' }, save));
  return { el, refresh };
}
