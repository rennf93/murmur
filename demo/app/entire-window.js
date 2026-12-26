/* The window that sets Entire up: it looks, asks the questions of `murmur entire setup`, lists what will be written, then does it.
   Its parts share one object, w: what the server found (look), what is picked, and the page's way to take the new state (done). */
import { h, radioGroup } from './dom.js';
import { api } from './api.js';
import { plural } from './format.js';
import { closeWin, win } from './new-group.js';
import { once, openLayer, toast } from './windows.js';

const show = (...kids) => win('Entire', [h('div', { class: 'en' }, kids)]);
// win() takes no close handler, so the layer is opened with one first.
function frame(onClose) {
  const layer = document.getElementById('group-layer');
  openLayer(layer, layer.querySelector('.icon-btn'), onClose);
}
const alert = (text) => h('p', { class: 'err', role: 'alert', text });
const button = (text, tip, onclick, cls) => h('button', { type: 'button', class: 'btn ' + (cls || 'btn-primary'), tip, onclick, text });
const cancel = (text) => h('button', { type: 'button', class: 'btn btn-ghost', 'data-close': true, tip: 'Close this window', text });
const post = (path, body, signal) => api(path, { method: 'POST', body, signal });
/** Where the checkpoints of a repository go, in words. */
export const goes = (r) => (r.place === 'here' ? 'checkpoints stay on this computer'
  : 'checkpoints go to ' + (r.place === 'code' ? 'origin, with the code' : r.remote));
const UPLOADS = {
  automatic: (to) => 'uploaded automatically to ' + (to || 'origin, with the code'),
  manual: () => 'uploaded only when you do it',
  off: () => 'not uploaded',
};
/** What Entire does in a repository on its own, in words. */
export function own({ enabled, everywhere, recorder, upload, remote, empty }) {
  if (empty) return 'No commit there yet, so there is nothing to record.';
  if (!enabled) return everywhere ? 'Entire is on for all repositories, so it can record this one too.' : 'Entire is off there and records nothing.';
  return recorder ? 'Recorded by Entire\'s own hooks, ' + UPLOADS[upload](remote) + '.' : 'Entire is on there, but no hook of Claude Code records it.';
}
// A place says where checkpoints go only while murmur records: compare stores "as-is" for every repository it never set up.
export function where(r, mode) {
  if (mode !== 'record') return own(r.own);
  return r.place === 'as-is' ? 'Set up by somebody else, murmur changes nothing there. ' + own(r.own) : 'Its ' + goes(r) + '.';
}

function problemList(problems) {
  return problems.map((p) => h('div', { class: 'field' }, h('p', { role: 'alert', text: p.name + ': ' + p.why }),
    (p.lines || []).map((line) => h('code', { class: 'set-code', text: line }))));
}
/** What did not work, each with the lines to take out. */
export function showProblems(problems) {
  frame();
  show(problemList(problems), h('div', { class: 'win-foot' }, cancel('Close')));
}

function check(name, under, tip, on, change) {
  // On the box for the keyboard, on the label for the pointer and a finger.
  const box = h('input', { type: 'checkbox', class: 'cb', tip });
  box.checked = on;
  box.addEventListener('change', () => change(box.checked));
  const words = h('span', { class: 'en-txt' }, h('span', { class: 'set-l', text: name }), under.map((text) => h('span', { class: 'set-d', text })));
  return { box, el: h('label', { class: 'en-pick', tip }, box, words) };
}
/** The picked repositories, with those of a picked folder. */
const chosen = (w) => w.look.repos.filter((r) => w.repos.has(r.shared) || w.look.folders.some((f) => w.folders.has(f.folder) && f.repos.includes(r.shared)));
const covered = (w, shared) => w.look.folders.some((f) => w.folders.has(f.folder) && f.repos.includes(shared));

function whereBlock(w, r) {
  if (r.asIs) {
    return h('div', { class: 'field' }, h('b', { text: r.name }),
      h('p', { class: 'muted', text: 'Entire is set up there already, so "as-is": murmur changes and uploads nothing there.' }));
  }
  const c = w.choice.get(r.shared);
  const input = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', tip: 'github:owner/name or gitlab:owner/name',
    'aria-label': 'Which repository, for ' + r.name });
  input.value = c.remote;
  input.addEventListener('input', () => { c.remote = input.value; });
  const name = h('div', { class: 'field' }, h('span', { class: 'label', text: 'Which repository? As github:owner/name or gitlab:owner/name.' }), input);
  name.hidden = c.place !== 'private';
  const places = radioGroup([{ value: 'here', label: 'This computer only', tip: 'The checkpoints stay on this computer' },
    { value: 'private', label: 'A repository that is not public', tip: 'You name it' },
    { value: 'code', label: 'With the code, to origin', tip: 'Only when origin is not public' }],
  c.place, (v) => { c.place = v; name.hidden = v !== 'private'; }, 'Where the checkpoints of ' + r.name + ' go');
  const who = radioGroup([{ value: false, label: 'Only for me', tip: 'Writes files that are not committed' },
    { value: true, label: 'For the whole project', tip: 'Writes files that are committed' }],
  c.whole, (v) => { c.whole = v; }, 'Who ' + r.name + ' is set up for');
  return h('div', { class: 'field' }, h('b', { text: r.name }), h('span', { class: 'label', text: 'Where do its checkpoints go?' }), places, name,
    h('span', { class: 'label', text: 'Who is it set up for?' }), who);
}
// Built once each and kept, so unticking and ticking again loses nothing typed.
function paintWhere(w) {
  const blocks = chosen(w).map((r) => w.blocks.get(r.shared) || w.blocks.set(r.shared, whereBlock(w, r)).get(r.shared));
  w.where.replaceChildren(...blocks);
}
function paintPicks(w) {
  // The line of a picked folder names its repositories already.
  for (const [shared, { box, el }] of w.boxes) {
    box.checked = w.repos.has(shared);
    el.hidden = covered(w, shared);
  }
  const alone = w.theirs.filter((r) => !covered(w, r.shared));
  w.fold.hidden = !alone.length;
  w.fold.replaceChildren(h('summary', { tip: 'Show or hide them', text: alone.length === 1 ? alone[0].name + ' needs no tick: its own hooks record it.'
    : alone.length ? alone[0].name + ' and ' + (alone.length - 1) + ' more need no tick: their own hooks record them.' : '' }),
    h('ul', { class: 'en-lines' }, alone.map((r) => h('li', { text: r.name + ': ' + own(r.own) }))));
  paintWhere(w);
}
function picks(w, mode) {
  const left = h('p', { class: 'muted', role: 'status' });
  const toggle = (set, key) => (on) => { if (on) set.add(key); else set.delete(key); left.textContent = ''; paintPicks(w); };
  const folders = w.look.folders.map((f) => {
    const c = check('the folder ' + f.folder, [f.names.join(', '), 'The whole conversation goes into each of these repositories.'],
      'Covers sessions started in this folder', w.folders.has(f.folder), toggle(w.folders, f.folder));
    w.folderBoxes.push(c.box);
    w.record.push(c.el.children[1].children[2]);
    return c.el;
  });
  // Where a project has its own hooks murmur stays out in both modes, so a tick would change nothing.
  w.theirs = w.look.repos.filter((r) => r.asIs && r.own.enabled && r.own.recorder === 'project' && !w.repos.has(r.shared));
  w.fold = h('details', { class: 'en-fold' });
  const offered = w.look.repos.filter((r) => !w.theirs.includes(r));
  const repos = offered.map((r) => {
    const c = check(r.name, [r.dir, r.picked ? where(r, mode) : own(r.own)], 'Pick this repository', false, toggle(w.repos, r.shared));
    w.boxes.set(r.shared, c);
    return c.el;
  });
  const all = button('All repositories', 'Every repository, no folder', () => {
    w.folders.clear();
    for (const box of w.folderBoxes) box.checked = false;
    for (const r of offered) w.repos.add(r.shared);
    left.textContent = w.look.folders.length ? 'Left out: ' + w.look.folders.map((f) => 'the folder ' + f.folder).join(', ')
      + '. A session started above a repository is only covered through its folder.' : '';
    paintPicks(w);
  }, 'btn-outline btn-s');
  return h('div', { class: 'field', role: 'group', 'aria-label': 'Which ones' },
    h('span', { class: 'set-l', text: 'Which ones? ' + (w.look.repos.some((r) => r.picked)
      ? 'Ticked is what you picked before. What you untick is left out from now on.' : 'Tick what murmur should cover.') }),
    w.fold, folders, repos,
    repos.length ? h('div', { class: 'set-ctl' }, all) : null,
    w.look.repos.length ? null : h('p', { text: 'No repository was found where the sessions of this computer run.' }), left);
}
const typed = (w) => w.words.value.split('\n').map((s) => s.trim()).filter(Boolean);
function wordsField(w, words) {
  const count = Array.isArray(words) ? words.length : words;
  w.words = h('textarea', { id: 'en-words', class: 'sm', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    tip: 'One word on a line, at least 3 characters' });
  const effect = h('p', { class: 'muted', role: 'status', text: 'Left empty, your words stay as they are.' });
  w.words.addEventListener('input', () => {
    w.touched = true;
    effect.textContent = typed(w).length ? 'These take the place of the words you have now.' : 'All your words will be taken out.';
  });
  return h('div', { class: 'field' },
    h('label', { for: 'en-words', text: 'Your own words that must never be in a checkpoint, one on a line' }),
    h('p', { class: 'muted', text: 'Keys and emails are always filtered. '
      + (count === null ? 'The words that are there cannot be read.' : 'You have ' + plural(count, 'word', 'words') + ' now.') }),
    w.words, effect);
}
function answerOf(w) {
  const repo = ({ shared, asIs }) => {
    if (w.mode === 'compare') return { shared };
    if (asIs) return { shared, place: 'as-is' };
    const { place, remote, whole } = w.choice.get(shared);
    return { shared, place, whole, ...(place === 'private' ? { remote: remote.trim() } : {}) };
  };
  const out = { mode: w.mode, folders: w.look.folders.filter((f) => w.folders.has(f.folder)).map((f) => f.folder), repos: chosen(w).map(repo) };
  if (w.mode === 'record' && w.touched) out.words = typed(w);
  return out;
}
function modeField(w) {
  const { version, recentEnough, records } = w.look;
  const says = h('p', { role: 'status' });
  const paint = () => {
    for (const part of w.record) part.hidden = w.mode !== 'record';
    says.textContent = w.mode === 'record' ? 'murmur records what you tick, except where a hook of Entire does it already, and uploads only what is clean.'
      : 'murmur only notes whether it would have caught your sessions too. It records and uploads nothing.';
  };
  const modes = radioGroup([{ value: 'compare', label: 'Compare', tip: 'Only notes, nothing is recorded' },
    { value: 'record', label: 'Record', tip: 'Record with Entire and upload what is clean' }],
  w.mode, (v) => { w.mode = v; paint(); }, 'Compare or record', 'seg2');
  return [h('div', { class: 'field' },
    h('p', { class: 'muted', text: 'Entire: ' + (version ?? 'not found') + (version !== null && !recentEnough ? ' (older than 0.14.1)' : '') }),
    records ? h('p', { text: 'Entire\'s own hooks already record on this computer. To leave it that way, press Cancel.' }) : null,
    modes, says), paint];
}
function confirmStep(w, answer, writes) {
  const nameOf = (shared) => w.look.repos.find((r) => r.shared === shared).name;
  const places = answer.repos.filter((r) => r.place && r.place !== 'as-is').map((r) => h('li', { text: nameOf(r.shared) + ': ' + goes(r) }));
  const toForm = () => { show(w.form); w.next.focus(); };
  const back = button('Back', 'Change the answers', toForm, 'btn-ghost');
  const go = button('Go on', 'Write this now', once(async () => {
    go.disabled = back.disabled = true;
    go.textContent = 'Setting up...';
    let got;
    try { got = await post('/api/entire', { ...answer, seen: writes }); } catch (e) {
      if (w.closed) toast('Could not set up Entire: ' + e.message, 'err');
      else { w.error.textContent = e.message; toForm(); }
      return;
    }
    finish(w, got);
  }));
  show(h('p', { class: 'set-l', text: 'This will be written:' }),
    writes.length ? h('ul', { class: 'en-lines' }, writes.map((line) => h('li', { text: line })))
      : h('p', { text: 'Nothing outside murmur\'s own folder.' }),
    places.length ? [h('p', { class: 'set-l', text: 'Where the checkpoints go:' }), h('ul', { class: 'en-lines' }, places)] : null,
    answer.mode === 'record' ? h('p', { text: 'A checkpoint holds the whole conversation, file contents included.' }) : null,
    h('div', { class: 'win-foot' }, back, go));
  // The form may have been at its end: the list is read from the top.
  document.getElementById('group-layer').querySelector('.win-body').scrollTop = 0;
  back.focus();
}
function finish(w, { view, problems }) {
  w.done(view);
  const ended = view.mode + ' is on for ' + plural(view.repos.length, 'repository', 'repositories');
  if (!w.closed) {
    if (problems.length) { showProblems(problems); return; }
    closeWin();
  }
  if (!problems.length) toast(ended);
  else toast('Entire: ' + problems.map((p) => p.name + ': ' + p.why).join('; '), 'err', { label: 'Show', run: () => showProblems(problems) });
}
function formStep(w, view) {
  const [mode, paintMode] = modeField(w);
  const list = picks(w, view.mode);
  w.where = h('div', { class: 'en' });
  const words = wordsField(w, view.words);
  w.record.push(w.where, words);
  w.error = alert('');
  w.next = button('Continue', 'See what will be written', once(async () => {
    w.error.textContent = '';
    const answer = answerOf(w);
    let writes;
    try { ({ writes } = await post('/api/entire/plan', answer)); } catch (e) {
      if (w.closed) toast(e.message, 'err'); else w.error.textContent = e.message;
      return;
    }
    if (!w.closed) confirmStep(w, answer, writes);
  }));
  w.form = [mode, list, w.where, words, h('div', { class: 'win-foot' }, w.error, cancel('Cancel'), w.next)];
  paintMode();
  paintPicks(w);
  show(w.form);
}
function start(w, look, mode) {
  w.look = look;
  w.mode = mode === 'record' ? 'record' : 'compare';
  w.folders = new Set(look.folders.filter((f) => f.picked).map((f) => f.folder));
  // Those picked with their folder go when the folder goes.
  w.repos = new Set(look.repos.filter((r) => r.picked && !covered(w, r.shared)).map((r) => r.shared));
  w.choice = new Map(look.repos.map((r) => [r.shared, { place: r.place === 'as-is' ? 'here' : r.place, remote: r.remote || '', whole: r.whole }]));
}
/** view: the section's state. done(view) takes the new one. */
export async function openEntire(view, done) {
  const stop = new AbortController();
  const w = { done, closed: false, touched: false, boxes: new Map(), folderBoxes: [], record: [], blocks: new Map() };
  frame(() => { w.closed = true; stop.abort(); });
  show(h('p', { role: 'status', text: 'Looking for repositories...' }));
  let look;
  try { look = await post('/api/entire/look', {}, stop.signal); } catch (e) {
    if (!w.closed) show(alert(e.message));
    return;
  }
  start(w, look, view.mode);
  formStep(w, view);
}
