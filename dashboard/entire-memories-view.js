/* The memories of the Entire page: the search, and the row that a review draws too. A row opens in place. */
import { api } from './api.js';
import { openCommit } from './commits.js';
import { el, h, icon, skRow } from './dom.js';
import { banner, askedSays, headOf, outLink, tabLinks } from './entire-head.js';
import { keptReviews } from './entire-line.js';
import { buttonsOf, byRepo, decision, doneSays, egressSays, failedSays, keyOfMemory, labelOf, lookedSays, newText, noneSays, older, placeSays, queryOf, settled,
  shortRepo, startSays, titleSays, unsureSays, windowOf } from './entire-memories.js';
import { ENTIRE, troubleSays } from './entire-reviews.js';
import { fmtN, nameOf, timeEl } from './format.js';
import { asked as inAddress, askFor, entire, review, session, withAsked } from './links.js';
import { draw, failure } from './rows.js';
import { onRedraw } from './state.js';
import { announce, confirmDialog, openMenu } from './windows.js';

/** By memory: the last answer of it opened, the press on it, and the line that press left. */
const answers = new Map();
const presses = new Map();
const lines = new Map();
/** By memory: what is typed as its new text. Once sent, the memory offers no window again. */
const drafts = new Map();
/** Open rows, by the way to them: a memory in the chain of another opens apart from its own row. */
const opened = new Set();
let windowOpen = false;

const nodesOf = (key) => [...document.querySelectorAll('.en-mem')].filter((n) => n.of.key === key);
const repaint = (key) => nodesOf(key).forEach(fill);

async function load(m, again) {
  const key = keyOfMemory(m);
  const query = new URLSearchParams({ id: m.id, repo: m.repo, ...(again ? { again: 1 } : {}) });
  try {
    const got = await api('/api/entire/memory?' + query);
    if (older(got, answers.get(key))) return;
    answers.set(key, got);
  } catch (e) {
    answers.set(key, { ...answers.get(key), asking: false, failed: e.message });
  }
  repaint(key);
}

function toggle(node) {
  const { m, path, key } = node.of;
  if (opened.has(path)) opened.delete(path);
  else {
    opened.add(path);
    load(m);
  }
  repaint(key);
}

async function press(m, body) {
  const key = keyOfMemory(m);
  // One press, one request: also for a button that was painted over in the meantime.
  if (presses.has(key)) return;
  const mine = { at: answers.get(key).at, done: false };
  presses.set(key, mine);
  lines.delete(key);
  repaint(key);
  let answer;
  let error;
  try {
    answer = await api('/api/entire/act', { method: 'POST', body });
    // Only what was read after the decision shows what it came to.
    mine.at = answer.at;
  } catch (e) {
    error = e;
    mine.at = answers.get(key)?.at ?? mine.at;
  }
  mine.done = true;
  const says = doneSays(body.do, answer, error, body.at);
  lines.set(key, says.text);
  announce(says.text);
  repaint(key);
  // The button that had the focus is off now.
  if (document.activeElement === document.body) nodesOf(key)[0]?.querySelector('.en-said')?.focus();
  await load(m, true);
}

/** The window before a new text or a retraction. What it names is what is sent. */
async function ask(what, m) {
  if (windowOpen) return;
  windowOpen = true;
  const w = windowOf(what, m);
  const ok = el.confirmOk;
  const old = h('div', { class: 'en-old', tabindex: '0', 'aria-label': 'The memory now', text: m.text });
  const key = keyOfMemory(m);
  let field = null;
  let body = [old];
  if (what === 'replace') {
    const says = h('p', { class: 'note-l', role: 'status' });
    field = h('textarea', { id: 'en-new', 'aria-label': 'The new text' });
    field.value = drafts.get(key) ?? m.text;
    if (drafts.has(key)) says.textContent = newText(m.text, field.value).says;
    field.addEventListener('input', () => {
      drafts.set(key, field.value);
      const now = newText(m.text, field.value);
      ok.disabled = !now.ok;
      says.textContent = now.says;
    });
    body = [old, field, says];
  }
  // `off` and the listener keep Replace shut while the text is the same; a `required` field would open it for any text.
  const agreed = confirmDialog({ title: w.title, text: w.text, confirmLabel: w.confirmLabel, danger: w.danger,
    off: !!field && !newText(m.text, field.value).ok, body: h('div', { class: 'en-win' }, body) });
  field?.focus();
  const yes = await agreed;
  windowOpen = false;
  if (yes) await press(m, decision(what, m, field?.value.trim()));
}

const BUTTON = {
  keep: ['Keep', 'Mark it as looked at and kept', (m) => press(m, decision('keep', m))],
  replace: ['Replace', 'Write a new text in its place', (m) => ask('replace', m)],
  retract: ['Retract', 'Take it out of use for good', (m) => ask('retract', m)],
  // The window names one place then, and that one is sent.
  retractHere: ['Retract on this computer', 'Do the other half', (m) => ask('retract', { ...m, online: false })],
  retractOld: ['Retract the old one', 'Do the other half', (m) => ask('retract', { ...m, online: false })],
};

/** Where an opened memory comes from, and what stands before and after it. */
function from(v, m, may, path, acts) {
  const links = [
    m.commit && h('button', { type: 'button', class: 'lk', tip: 'Open the commit', 'data-k': 'mc:' + path,
      onclick: () => openCommit({ repo: m.repo, sha: m.commit }) },
      'Commit: ' + (v.title || m.commit.slice(0, 7))),
    m.session && (v.handle
      ? h('a', { class: 'lk', href: session(v.handle), tip: 'Open the session', 'data-k': 'ms:' + path }, 'Session: ' + nameOf(v.handle))
      : h('span', { class: 'muted', tip: m.session, text: 'Session: ' + m.session.slice(0, 8) })),
    v.review && h('a', { class: 'lk', href: review(v.review.owner, v.review.repo, v.review.number), tip: v.review.title, 'data-k': 'mr:' + path },
      'Review: ' + v.review.repo + ' ' + (v.review.pr ?? v.review.number)),
  ].filter(Boolean);
  const chain = (title, list) => (list.length
    ? h('div', { class: 'en-chain' }, h('p', { class: 'en-chain-h', text: title }), list.map((n) => memoryRow(n, may, path + '>' + keyOfMemory(n))))
    : null);
  // What can be done stands above the chain, so it is clear which memory it is about.
  return [links.length ? h('div', { class: 'en-links' }, links) : null, unsureSays(v).map((text) => h('p', { class: 'note-l', text })), acts,
    chain('Replaced by', v.newer), chain('It replaced', v.older)];
}

const troubled = (got) => {
  if (got.failed) return 'Could not open it: ' + got.failed;
  if (!got.trouble || got.asking) return null;
  return got.trouble.why === 'unknown' ? 'Could not open it: ' + got.trouble.text + '.' : troubleSays(got.trouble, '').text;
};

const goneSays = (m) => (m.status === 'superseded' ? 'A newer memory took its place' : 'Taken out of use')
  + (m.stillHere ? ' online; this computer still uses it' : '');

function fill(node) {
  const { key, path, may, named } = node.of;
  const open = opened.has(path);
  const got = answers.get(key);
  const v = got?.value;
  const m = (open && v?.memory) || node.of.m;
  const held = presses.get(key);
  if (held && settled(held, got)) presses.delete(key);
  const busy = presses.has(key);
  const says = lines.get(key);
  draw(node, JSON.stringify([m, open, open && got, busy, says]), () => {
    const label = labelOf(m);
    const { buttons, note, link } = buttonsOf(got, may);
    const trouble = open && got && troubled(got);
    const button = (id) => {
      const [text, tip, run] = BUTTON[id];
      return h('button', { type: 'button', class: 'btn btn-s btn-outline' + (id.startsWith('retract') ? ' btn-danger-t' : ''), tip, disabled: busy,
        'data-k': id + ':' + path,
        onclick: () => run(v.memory) }, text);
    };
    return [
      h('div', { class: 'en-mem-top' },
        h('button', { type: 'button', class: 'en-mem-text' + (label ? ' gone' : ''), 'aria-expanded': String(open), 'data-k': 'm:' + path,
          tip: open ? 'Close' : 'Where it comes from, and what can be done', onclick: () => toggle(node), text: m.text }),
        label ? h('span', { class: 'badge', text: label, tip: goneSays(m) }) : null),
      h('span', { class: 'en-facts' }, [m.kind, named ? h('span', { tip: m.repo, text: shortRepo(m.repo) }) : null, placeSays(m),
        m.at ? timeEl(m.at) : null, m.kept ? 'kept' : null]
        .filter(Boolean).flatMap((k, i) => (i ? [' \u00b7 ', k] : [k]))),
      says ? h('p', { class: 'en-said', role: 'status', tabindex: '-1', 'data-k': 'said:' + path, text: says }) : null,
      !open ? null : h('div', { class: 'en-mem-more' },
        !got || (got.asking && !v) ? h('p', { class: 'muted', text: 'Looking.' }) : null,
        trouble ? h('p', { class: 'note-l', text: trouble }) : null,
        v ? from(v, m, may, path, buttons.length ? h('div', { class: 'en-acts' }, buttons.map(button)) : null) : null,
        note ? h('p', { class: 'note-l' }, note + ' ', link ? outLink(ENTIRE, 'Open in Entire', 'On entire.com, in a new tab') : null) : null),
    ];
  });
}

/** `may`: whether this place may decide on it. `named`: whether it says its repository, which a heading above it may do. */
export function memoryRow(m, may, path, named = true) {
  const node = h('div', { class: 'en-mem', 'data-id': m.id });
  node.of = { m, may, path, named, key: keyOfMemory(m) };
  node.addEventListener('click', (e) => {
    if (e.target.closest('.en-mem') === node && !e.target.closest('a, button, .en-mem-more') && !String(getSelection())) toggle(node);
  });
  fill(node);
  return node;
}
export const reviewMemory = (m, may) => memoryRow(m, may, 'review:' + keyOfMemory(m));

const shown = () => (opened.size ? [...document.querySelectorAll('.en-mem')].filter((n) => opened.has(n.of.path)) : []);
export const reloadShown = (again) => Promise.all(shown().map((n) => load(n.of.m, again)));
/** The frame's ten seconds: an answer still awaited is read again, in case its event was missed. */
const reloadAwaited = () => shown().filter((n) => answers.get(n.of.key)?.asking).forEach((n) => load(n.of.m));
onRedraw('entire', (part) => {
  if (!part.startsWith('memory/')) return;
  const node = nodesOf(part.slice('memory/'.length))[0];
  if (node) load(node.of.m);
});

/** A filter: a button that opens its choices. */
function menu(narrow, chosen, label, name, values, all) {
  const button = h('button', { type: 'button', class: 'btn btn-outline btn-s en-menu', 'aria-haspopup': 'menu', tip: 'Filter by ' + label.toLowerCase() });
  button.addEventListener('click', () => openMenu(button,
    ['', ...values()].map((v) => ({ label: v || all, checked: v === chosen(), run: () => narrow({ [name]: v }) })), { label }));
  return button;
}

function panel(host, head, form) {
  const egress = h('p', { class: 'en-note muted en-egress' });
  const body = h('div', { class: 'en-body' });
  host.replaceChildren(h('div', { class: 'page-in' }, head, h('section', { class: 'panel en-list en-mems', 'aria-label': 'Memories' }, form, egress, body)));
  return { egress, body };
}

/** So many of a repository murmur gives without a search; a repository with fewer has no more. */
const EACH = 3;

/** The field and the filters. `query` and `rows` give what stands now. */
function filters({ query, rows, narrow, submit }) {
  const box = h('input', { type: 'search', 'aria-label': 'Search memories', placeholder: 'Search, then Enter', autocomplete: 'off',
    maxlength: '300' });
  box.value = query().q;
  const sorted = (values) => [...new Set(values.filter(Boolean))].sort();
  const known = () => [...(rows()?.rows ?? []).map((m) => m.repo), ...(keptReviews()?.rows ?? []).map((r) => r.owner + '/' + r.repo), query().repo];
  const repos = menu(narrow, () => query().repo, 'Repository', 'repo', () => sorted(known()), 'All repositories');
  const kinds = menu(narrow, () => query().kind, 'Kind', 'kind', () => sorted([...(rows()?.kinds ?? []), query().kind]), 'Any kind');
  const all = h('input', { type: 'checkbox', class: 'cb', tip: 'Also show what is out of use' });
  all.checked = !!query().all;
  all.addEventListener('change', () => narrow({ all: all.checked ? '1' : '' }));
  const form = h('form', { class: 'tbar' }, h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), box), repos, kinds,
    h('label', { class: 'en-all' }, all, 'Also replaced and retracted'));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit({ ...query(), q: box.value.trim() });
  });
  return { form, box, repos, kinds, all };
}

/** One repository: its name, and without a search how many it has here and the way to more. `twin`: another one has the same name. */
function section(query, rows, counts, twin) {
  const { repo } = rows[0];
  const here = counts[repo.toLowerCase()];
  const more = !query.q && rows.length >= EACH;
  return h('section', { class: 'en-group', 'aria-label': repo },
    h('div', { class: 'en-repo' }, h('h3', { tip: repo, text: twin ? repo : shortRepo(repo) }),
      here ? h('span', { class: 'muted num', tip: 'Memories on this computer', text: fmtN(here) }) : null, h('span', { class: 'spacer' }),
      more ? h('a', { class: 'lk', href: withAsked(entire('memories'), { ...query, repo }), 'data-k': 'more:' + repo, tip: 'The 50 newest of this repository',
        'aria-label': 'Show more of ' + shortRepo(repo) }, 'Show more') : null),
    rows.map((m) => memoryRow(m, true, keyOfMemory(m), false)));
}

/** Under the field: what was found, or why nothing is there. */
function results(query, got, failed, search, reading) {
  if (failed && !got) return failure(failed, () => search());
  const value = got?.value;
  const trouble = got && !got.asking ? banner(got) : null;
  if (!value) return [trouble, !got || got.asking ? h('div', null, skRow(), skRow(), skRow()) : null];
  const wrong = failedSays(value.failed);
  const rows = [...value.rows, ...reading.filter((m) => !value.rows.some((r) => keyOfMemory(r) === keyOfMemory(m)))];
  const groups = byRepo(rows);
  const names = groups.map(([m]) => shortRepo(m.repo));
  return [trouble,
    h('div', { class: 'en-found' }, h('h2', { class: 'en-h' }, titleSays(query) + ' ',
      query.q || query.repo ? h('span', { class: 'muted num', tip: 'Memories in this list', text: String(rows.length) }) : null),
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted num', role: 'status', tip: 'Repositories asked', text: lookedSays(value, got.asking) })),
    value.brain ? null : h('p', { class: 'en-note note-l' }, 'Brain is not on this computer. Entire\'s own page says how to add it. ',
      outLink(ENTIRE, 'Open entire.com', 'Opens entire.com in a new tab')),
    wrong ? h('details', { class: 'en-note note-l en-wrong' }, h('summary', { 'data-k': 'wrong', text: wrong.summary }),
      wrong.lines.map((text) => h('p', { text }))) : null,
    query.repo ? rows.map((m) => memoryRow(m, true, keyOfMemory(m), false))
      : groups.map((own, i) => section(query, own, value.counts, names.indexOf(names[i]) !== names.lastIndexOf(names[i]))),
    rows.length || got.asking || !noneSays(query, value) ? null : h('p', { class: 'en-note muted', text: noneSays(query, value) })];
}

/** Later answers can go in above an opened row, or take its place among the newest: it stays, and where it is read. */
function drawAround(host, body, sig, make) {
  const reading = shown().filter((n) => n.of.path === n.of.key);
  const top = reading[0]?.getBoundingClientRect().top;
  draw(body, sig, () => make(reading.map((n) => n.of.m)));
  const now = reading.length && shown().find((n) => n.of.path === reading[0].of.path);
  if (now) host.scrollTop += now.getBoundingClientRect().top - top;
}

const addressOf = (query) => String(new URLSearchParams(Object.entries(query).filter(([, v]) => v)));

/* The search is in the address, so Back and a reload bring it back; another search drops what was found for the one before. */
export function memoriesTab(host, tabs, reviews) {
  let query = queryOf(inAddress());
  let got = null;
  let failed = null;
  const address = () => addressOf(query);
  async function search(again) {
    const mine = address();
    try {
      const answer = await api('/api/entire/memories?' + mine + (again ? '&again=1' : ''));
      if (mine !== address() || older(answer, got)) return undefined;
      got = answer;
      failed = null;
    } catch (e) {
      if (mine !== address()) return undefined;
      failed = e;
    }
    return paint();
  }
  function show(next) {
    query = next;
    got = null;
    failed = null;
    box.value = query.q;
    all.checked = !!query.all;
    paint();
    return search();
  }
  const head = headOf(() => Promise.all([search(true), reloadShown(true)]));
  const narrow = (more) => { askFor(more); show({ ...query, ...more }); };
  const { form, box, repos, kinds, all } = filters({ query: () => query, rows: () => got?.value, narrow, submit: (next) => {
    if (next.q === query.q) return search(true);
    history.pushState(null, '', withAsked(entire('memories'), next));
    return show(next);
  } });
  const { egress, body } = panel(host, head.node, form);
  window.addEventListener('popstate', () => show(queryOf(inAddress())));

  function paint() {
    const counts = tabs.map((t) => t.count?.());
    draw(head.tabs, JSON.stringify(counts), () => tabLinks(tabs, 'memories', counts));
    head.asked.textContent = askedSays(got, failed);
    repos.textContent = query.repo ? shortRepo(query.repo) : 'All repositories';
    kinds.textContent = query.kind || 'Any kind';
    const told = reviews() ?? got?.value;
    egress.textContent = (query.q ? '' : startSays(told) + ' ') + egressSays(told);
    drawAround(host, body, JSON.stringify([address(), got, failed?.message]), (reading) => results(query, got, failed, search, reading));
  }
  onRedraw('entire', (part) => { if (part === 'memories') search(); });
  paint();
  return {
    load: () => search(),
    refresh() {
      if (got?.asking) search();
      reloadAwaited();
      paint();
    },
    paint,
  };
}
