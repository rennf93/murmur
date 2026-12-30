/* The Agents tab: whether the agents record and remember, per repository of the last week, and the sessions of the last month. */
import { api } from './api.js';
import { h, icon, skRow } from './dom.js';
import { ASKING, askedSays as askedCell, headline, inSays, marksSay, memoriesSays, ordered, percent, waitingSays } from './entire-agents.js';
import { askedSays, banner, headOf, tabLinks } from './entire-head.js';
import { shortRepo } from './entire-memories.js';
import { nameOf, timeEl } from './format.js';
import { session } from './links.js';
import { draw, failure } from './rows.js';
import { onRedraw } from './state.js';

const PAGE = 20;
const COLUMNS = ['Repository', 'Commits', 'With checkpoint', 'Waiting', 'New memories', 'Brain asked'];

const muted = (text) => (text === ASKING ? h('span', { class: 'muted', text }) : text);

function repoRows(r) {
  const waits = waitingSays(r);
  const asked = askedCell(r);
  const cell = (i, mark, ...value) => h('td', { 'data-l': COLUMNS[i], class: mark && r.marks.includes(mark) ? 'en-marked' : null },
    mark && r.marks.includes(mark) ? [icon('alert', 's'), h('span', { class: 'sr-only', text: 'Needs a look: ' })] : null, value);
  return h('tbody', null,
    h('tr', null,
      h('td', null, h('b', { class: 'clip', tip: r.repo, text: shortRepo(r.repo) }),
        r.marks.length ? h('span', { class: 'badge waiting', text: 'Needs a look', tip: 'The sentence below says why' }) : null),
      cell(1, null, String(r.commits)),
      cell(2, r.marks.includes('setup') ? 'setup' : 'checkpoints', h('span', { tip: r.recorded + ' of ' + r.commits, text: percent(r) })),
      cell(3, 'waiting', h('span', { class: waits === ASKING ? 'muted' : null, tip: r.upload === 'off' ? 'Uploading checkpoints is off for this project' : null,
        text: waits })),
      cell(4, 'memories', muted(memoriesSays(r.memories, r.asking))),
      cell(5, null, asked === null ? timeEl(r.asked) : muted(asked))),
    r.marks.length ? h('tr', { class: 'en-note-row' }, h('td', { colspan: String(COLUMNS.length) },
      h('span', { text: marksSay(r) }))) : null);
}

/** `ui`: how many are shown, which are spelled out, and what paints again. */
function sessionRow(sess, ui) {
  const many = sess.repos.length > 1;
  const spelt = ui.open.has(sess.id);
  const toggle = () => {
    if (spelt) ui.open.delete(sess.id); else ui.open.add(sess.id);
    ui.paint();
  };
  const where = many ? h('button', { type: 'button', class: 'lk', 'aria-expanded': String(spelt), 'data-k': 'in:' + sess.id, tip: sess.repos.join(', '),
    text: inSays(sess.repos), onclick: toggle }) : sess.repos.length ? h('span', { tip: sess.repos[0], text: inSays(sess.repos.map(shortRepo)) }) : null;
  return h('li', { class: 'en-ses' },
    sess.handle ? h('a', { class: 'lk clip', href: session(sess.handle), 'data-k': 's:' + sess.id, tip: 'Open the session', text: nameOf(sess.handle) })
      : h('span', { class: 'clip', text: sess.name || 'A session without a name' }),
    h('span', { class: 'en-facts' }, sess.agent ? sess.agent + ' \u00b7 ' : null, where, where ? ' \u00b7 ' : null, timeEl(sess.at)),
    spelt ? h('span', { class: 'en-facts en-spelt', text: sess.repos.join(', ') }) : null);
}

function sessionsPart({ value, asking }, ui) {
  const why = value.failed.filter((f) => !f.repo).map((f) => f.text).join('. ');
  const list = value.sessions;
  const none = asking ? 'Still asking.' : 'Entire did not list the sessions' + (why ? ': ' + why : '') + '.';
  const more = () => {
    ui.shown += PAGE;
    ui.paint();
  };
  return h('section', { class: 'panel en-group', 'aria-label': 'Sessions of the last 30 days' },
    h('h2', { class: 'en-h', text: 'Sessions of the last 30 days' }),
    list === null ? h('p', { class: 'en-note muted', text: none })
      : list.length ? h('ul', null, list.slice(0, ui.shown).map((s) => sessionRow(s, ui))) : h('p', { class: 'en-note muted', text: 'None.' }),
    list && list.length > ui.shown
      ? h('button', { type: 'button', class: 'btn btn-outline btn-s en-more', 'data-k': 'more', tip: 'Show the next ' + PAGE, onclick: more },
        'Show more') : null);
}

function reposPart(value) {
  // Without sessions the failures without a repository are said there.
  const wrong = value.failed.filter((f) => f.repo || value.sessions !== null);
  return h('section', { class: 'panel', 'aria-label': 'Repositories of the last 7 days' },
    h('h2', { class: 'en-h', text: headline(value) }),
    value.brain ? null : h('p', { class: 'en-note note-l', text: 'Brain is not on this computer.' }),
    wrong.length ? h('details', { class: 'en-note note-l en-wrong' }, h('summary', { 'data-k': 'wrong', text: 'Not everything could be asked' }),
      wrong.map((f) => h('p', { text: (f.repo ? f.repo + ': ' : '') + f.text }))) : null,
    value.repos.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, COLUMNS.map((c) => h('th', { scope: 'col', text: c })))),
      ordered(value.repos).map(repoRows)) : null);
}

export function agentsTab(host, tabs) {
  let got = null;
  let failed = null;
  const ui = { shown: PAGE, open: new Set(), paint: () => paint() };

  async function load(again) {
    try {
      got = await api('/api/entire/agents' + (again ? '?again=1' : ''));
      failed = null;
    } catch (e) {
      failed = e;
    }
    paint();
  }
  const head = headOf(() => load(true));
  const body = h('div', { class: 'en-body en-agents' });
  host.replaceChildren(h('div', { class: 'page-in' }, head.node, body));

  function all() {
    if (failed && !got) return failure(failed, () => load());
    const value = got?.value;
    const trouble = got && !got.asking ? banner(got) : null;
    if (!value) return [trouble, !got || got.asking ? h('div', { class: 'panel' }, skRow(), skRow(), skRow()) : null];
    return [trouble, reposPart(value), sessionsPart(got, ui)];
  }

  function paint() {
    const counts = tabs.map((t) => t.count?.());
    draw(head.tabs, JSON.stringify(counts), () => tabLinks(tabs, 'agents', counts));
    head.asked.textContent = askedSays(got, failed);
    draw(body, JSON.stringify([got, failed?.message, ui.shown, [...ui.open]]), all);
  }
  onRedraw('entire', (part) => { if (part === 'agents') load(); });
  paint();

  return {
    load: () => load(),
    refresh() {
      if (got?.asking) load();
      paint();
    },
    paint,
  };
}
