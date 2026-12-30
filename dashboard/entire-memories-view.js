/* The memories of the Entire page: the repositories, the search, and the row that a review draws too. A row or a repository opens in place. */
import { api } from './api.js';
import { openCommit } from './commits.js';
import { el, h, icon, skRow } from './dom.js';
import { banner, askedSays, headOf, outLink, tabLinks } from './entire-head.js';
import { askedOf, buttonsOf, byRepo, decision, doneSays, egressSays, failedSays, keyOfMemory, labelOf, lookedSays, namesOf, newText, noneSays, older, placeSays,
  queryOf, repositoriesSays, settled, shortRepo, startSays, titleSays, unsureSays, windowOf } from './entire-memories.js';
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

/** So many of an opened repository are shown; the others are behind `Show more`. */
const EACH = 3;

/** The field and the filters. `query`, `found` (kinds) and `names` (repositories) give what stands now. */
function filters({ query, found, names, narrow, submit }) {
  const box = h('input', { type: 'search', 'aria-label': 'Search memories', placeholder: 'Search, then Enter', autocomplete: 'off',
    maxlength: '300' });
  box.value = query().q;
  const sorted = (values) => [...new Set(values.filter(Boolean))].sort();
  const repos = menu(narrow, () => query().repo, 'Repository', 'repo', () => sorted([...names(), query().repo]), 'All repositories');
  const kinds = menu(narrow, () => query().kind, 'Kind', 'kind', () => sorted([...found(), query().kind]), 'Any kind');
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

const skeletons = () => h('div', null, skRow(), skRow(), skRow());
const noBrain = () => h('p', { class: 'en-note note-l' }, 'Brain is not on this computer. Entire\'s own page says how to add it. ',
  outLink(ENTIRE, 'Open entire.com', 'Opens entire.com in a new tab'));
function wrongOf(failed, key) {
  const wrong = failedSays(failed);
  return wrong ? h('details', { class: 'en-note note-l en-wrong' }, h('summary', { 'data-k': key, text: wrong.summary }),
    wrong.lines.map((text) => h('p', { text }))) : null;
}
const none = (query, value) => (noneSays(query, value) ? h('p', { class: 'en-note muted', text: noneSays(query, value) }) : null);
const rowsOf = (rows) => rows.map((m) => memoryRow(m, true, keyOfMemory(m), false));
/** `rows`, and those of `reading` that are no longer among them. */
const keeping = (rows, reading) => [...rows, ...reading.filter((m) => !rows.some((r) => keyOfMemory(r) === keyOfMemory(m)))];

/** Under the field with words or a chosen repository: what was found, or why nothing is there. */
function results(query, got, failed, search, reading) {
  if (failed && !got) return failure(failed, search);
  const value = got?.value;
  const trouble = got && !got.asking ? banner(got) : null;
  if (!value) return [trouble, !got || got.asking ? skeletons() : null];
  const rows = keeping(value.rows, reading);
  const groups = byRepo(rows);
  const names = namesOf(groups.map(([m]) => m.repo));
  return [trouble,
    h('div', { class: 'en-found' }, h('h2', { class: 'en-h' }, titleSays(query) + ' ',
      h('span', { class: 'muted num', tip: 'Memories in this list', text: String(rows.length) })),
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted num', role: 'status', tip: 'Repositories asked', text: lookedSays(value, got.asking) })),
    value.brain ? null : noBrain(),
    wrongOf(value.failed, 'wrong'),
    query.repo ? rowsOf(rows) : groups.map((own, i) => h('section', { class: 'en-group', 'aria-label': own[0].repo },
      h('div', { class: 'en-repo' }, h('h3', { tip: own[0].repo, text: names[i] })), rowsOf(own))),
    rows.length || got.asking ? null : none(query, value)];
}

/** Inside an opened repository: its 3 newest, or why there are none. */
function inside(repo, query, held, retry, reading) {
  const got = held?.got;
  if (held?.failed && !got) return failure(held.failed, retry);
  const value = got?.value;
  const trouble = got && !got.asking ? banner(got) : null;
  if (!value) return [trouble, !got || got.asking ? skeletons() : null];
  const rows = keeping(value.rows.slice(0, EACH), reading.filter((m) => m.repo.toLowerCase() === repo.toLowerCase()));
  return [trouble,
    value.brain ? null : noBrain(),
    wrongOf(value.failed, 'wrong:' + repo),
    rowsOf(rows),
    value.rows.length > EACH ? h('p', { class: 'en-note' }, h('a', { class: 'lk en-more', href: withAsked(entire('memories'), { ...query, repo }),
      'data-k': 'more:' + repo, tip: 'The 50 newest of this repository', 'aria-label': 'Show more of ' + shortRepo(repo) }, 'Show more')) : null,
    rows.length ? null : got.asking ? h('p', { class: 'en-note muted', text: 'Still asking.' }) : none(query, value)];
}

/** One repository of the list: its heading is the button that opens it. */
function repoSection({ repo, at }, name, { open, held, toggle, body }) {
  const isOpen = open.has(repo);
  const count = held?.got?.value?.counts[repo.toLowerCase()];
  const time = at ? timeEl(at) : null;
  if (time) time.dataset.tip = 'Last commit here: ' + time.dataset.tip;
  return h('section', { class: 'en-group en-one', 'aria-label': repo },
    h('h3', { class: 'en-h' }, h('button', { type: 'button', 'aria-expanded': String(isOpen), 'data-k': 'open:' + repo,
      tip: isOpen ? 'Hide its memories' : 'Show its memories', onclick: () => toggle(repo) },
      h('span', { class: 'en-name', text: name }), count ? h('span', { class: 'muted num', tip: 'Memories on this computer', text: fmtN(count) }) : null,
      h('span', { class: 'spacer' }), time, icon('down', 's'))),
    isOpen ? body(repo) : null);
}

/** Below the others, closed: the `n` repositories without memories here, so that they do not bury those that have some. */
function noneSection(n, { open, toggle }, body) {
  return h('section', { class: 'en-group en-rest', 'aria-label': 'No memories on this computer' },
    h('h2', { class: 'en-h' }, h('button', { type: 'button', 'aria-expanded': String(open), 'data-k': 'none',
      tip: open ? 'Hide these' : 'Show these', onclick: toggle },
      h('span', null, 'No memories on this computer ', h('span', { class: 'muted num', tip: 'Repositories in this group', text: String(n) })),
      h('span', { class: 'spacer' }), icon('down', 's'))),
    open ? body() : null);
}

/** Under the field without words or a chosen repository: every repository, each closed until it is opened.
    `one`: what a repository's section needs; `group`: that of those without memories. */
function repositoryList(query, listed, retry, one, group) {
  const { got, failed } = listed;
  if (failed && !got) return failure(failed, retry);
  const value = got?.value;
  const trouble = got && !got.asking ? banner(got) : null;
  if (!value) return [trouble, !got || got.asking ? skeletons() : null];
  const names = namesOf(value.rows.map((r) => r.repo));
  const rows = value.rows.map((r, i) => ({ ...r, name: names[i] }));
  const [has, without] = [rows.filter((r) => !r.none), rows.filter((r) => r.none)];
  const sections = (of) => of.map((r, i) => [r.here || (i && !of[i - 1].here) ? null : h('h2', { class: 'en-h en-only muted', text: 'Only online' }),
    repoSection(r, r.name, one(r.repo))]);
  return [trouble,
    value.brain ? [h('div', { class: 'en-found' }, h('h2', { class: 'en-h', text: titleSays(query) }), h('span', { class: 'spacer' }),
      h('span', { class: 'muted num', tip: 'Listed here', text: repositoriesSays(has.length) }))] : noBrain(),
    wrongOf(value.failed, 'wrong'),
    sections(has),
    without.length ? noneSection(without.length, group, () => sections(without)) : null,
    value.rows.length || got.asking || !value.brain ? null : none(query, value)];
}

/** Later answers can go in above an opened row, or take its place among the newest: it stays, and where it is read.
    `still`: the page stays where it is, as when a repository is opened or closed. */
function drawAround(host, body, sig, make, still) {
  const reading = shown().filter((n) => n.of.path === n.of.key);
  const top = still ? undefined : reading[0]?.getBoundingClientRect().top;
  draw(body, sig, () => make(reading.map((n) => n.of.m)));
  const now = top !== undefined && shown().find((n) => n.of.path === reading[0].of.path);
  if (now) host.scrollTop += now.getBoundingClientRect().top - top;
}

const addressOf = (query) => String(new URLSearchParams(Object.entries(query).filter(([, v]) => v)));

/** One question to murmur into `held`; an answer nobody waits for any more is dropped. */
async function read(held, path, current) {
  try {
    const got = await api(path);
    if (!current() || older(got, held.got)) return false;
    Object.assign(held, { got, failed: null });
  } catch (e) {
    if (!current()) return false;
    held.failed = e;
  }
  return true;
}

/** What is open stays with this entry of the history: a reload and Back find it, a new visit does not. `none`: the group of those without memories. */
const openKept = () => ({ open: new Set(history.state?.open ?? []), none: history.state?.none === true });

/** What opens and closes a repository, and the group of those without memories. */
function toggles(at, { ask, listed }, paint) {
  const keep = () => {
    history.replaceState({ ...history.state, open: [...at.open], none: at.none }, '');
    paint(true);
  };
  return {
    toggle(repo) {
      if (!at.open.delete(repo)) {
        at.open.add(repo);
        ask(inRepo(at, repo));
      }
      keep();
    },
    toggleNone() {
      at.none = !at.none;
      // Out of sight, so nothing is asked about them.
      if (!at.none) listed.got.value.rows.filter((r) => r.none).forEach((r) => at.open.delete(r.repo));
      keep();
    },
  };
}

const searching = ({ query }) => !!(query.q || query.repo);
const inRepo = ({ query }, repo) => addressOf({ repo, kind: query.kind, all: query.all });
const askedNow = (at) => (searching(at) ? [addressOf(at.query)] : [...at.open].map((repo) => inRepo(at, repo)));

/** What the tab asks murmur. `at`: the query and the open repositories as they stand now. */
function questions(at, paint) {
  const listed = {};
  /** By what was asked: the search, or one open repository. */
  const had = new Map();
  async function ask(address, again) {
    const held = had.get(address) ?? {};
    had.set(address, held);
    if (await read(held, '/api/entire/memories?' + address + (again ? '&again=1' : ''), () => had.get(address) === held)) paint();
  }
  async function list(again) {
    if (await read(listed, '/api/entire/repositories' + (again ? '?again=1' : ''), () => true)) paint();
  }
  const shownAgain = (again) => Promise.all(askedNow(at).map((address) => ask(address, again)));
  const everything = (again) => Promise.all([list(again), shownAgain(again)]);
  const found = () => [listed, ...had.values()].flatMap((h) => h.got?.value?.kinds ?? []);
  const names = () => (listed.got?.value?.rows ?? []).map((r) => r.repo);
  return { listed, had, ask, list, shownAgain, everything, found, names };
}

/** Under the field: what was asked for, or every repository. The second argument: the questions, and what opens one. */
function bodyOf({ query, open, none }, { listed, had, ask, list, toggle, toggleNone }, reading) {
  if (searching({ query })) {
    const address = addressOf(query);
    const held = had.get(address) ?? {};
    return results(query, held.got, held.failed, () => ask(address), reading);
  }
  const one = (repo) => {
    const address = inRepo({ query }, repo);
    return { open, toggle, held: had.get(address), body: () => inside(repo, query, had.get(address), () => ask(address), reading) };
  };
  return repositoryList(query, listed, () => list(), one, { open: none, toggle: toggleNone });
}

/* The search is in the address, so Back and a reload bring it back; another search drops what was found for the one before. */
export function memoriesTab(host, tabs) {
  const at = { query: queryOf(inAddress()), ...openKept() };
  const ui = questions(at, () => paint());
  const { listed, had, ask, list, shownAgain, everything } = ui;
  function show(next) {
    at.query = next;
    had.clear();
    box.value = next.q;
    all.checked = !!next.all;
    paint();
    return shownAgain();
  }
  Object.assign(ui, toggles(at, ui, (still) => paint(still)));
  const head = headOf(() => Promise.all([everything(true), reloadShown(true)]));
  const narrow = (more) => { askFor(more); show({ ...at.query, ...more }); };
  const { form, box, repos, kinds, all } = filters({ query: () => at.query, narrow, found: ui.found, names: ui.names, submit: (next) => {
    if (next.q === at.query.q) return shownAgain(true);
    history.pushState(history.state, '', withAsked(entire('memories'), next));
    return show(next);
  } });
  const { egress, body } = panel(host, head.node, form);
  window.addEventListener('popstate', () => { Object.assign(at, openKept()); show(queryOf(inAddress())); });

  function paint(still) {
    const { query } = at;
    const counts = tabs.map((t) => t.count?.());
    draw(head.tabs, JSON.stringify(counts), () => tabLinks(tabs, 'memories', counts));
    const held = askedNow(at).map((address) => had.get(address) ?? {});
    head.asked.textContent = searching(at) ? askedSays(held[0].got, held[0].failed) : askedSays(askedOf(held), null);
    repos.textContent = query.repo ? shortRepo(query.repo) : 'All repositories';
    kinds.textContent = query.kind || 'Any kind';
    const told = listed.got?.value ?? held[0]?.got?.value;
    egress.textContent = (query.q ? '' : startSays(told) + ' ') + egressSays(told);
    const sig = JSON.stringify([addressOf(query), listed.got, listed.failed?.message, [...at.open], at.none,
      [...had].map(([a, h]) => [a, h.got, h.failed?.message])]);
    drawAround(host, body, sig, (reading) => bodyOf(at, ui, reading), still);
  }
  onRedraw('entire', (part) => {
    if (part === 'repositories') list();
    else if (part === 'memories') shownAgain();
  });
  paint();
  return {
    load: () => everything(),
    refresh() {
      if (listed.got?.asking) list();
      askedNow(at).filter((address) => had.get(address)?.got?.asking).forEach((address) => ask(address));
      reloadAwaited();
      paint();
    },
    paint,
  };
}
