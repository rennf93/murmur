/* The Entire section of Settings: the mode, where each repository's checkpoints go and what is held. Its parts share one object, es. */
import { h } from './dom.js';
import { api } from './api.js';
import { ago, plural } from './format.js';
import { confirmDialog, copyBtn, once, toast } from './windows.js';
import { goes, openEntire, showProblems } from './entire-window.js';

const HELD = 'murmur entire held';
const MODES = {
  off: ['Off', 'Nothing is recorded or uploaded by murmur.'],
  compare: ['Compare', 'murmur only notes what it would record. It records and uploads nothing itself; each repository says what Entire does there on its own.'],
  record: ['Record', 'murmur records the picked repositories with Entire. It uploads only what is clean, and only to the places you picked.'],
};
const UPLOADS = {
  automatic: (to) => 'uploaded automatically to ' + (to || 'origin, with the code'),
  manual: () => 'uploaded only when you do it',
  off: () => 'not uploaded',
};
function own({ enabled, everywhere, recorder, upload, remote }) {
  if (!enabled) return everywhere ? 'Entire is on for all repositories, so it can record this one too.' : 'Entire is off there and records nothing.';
  return recorder ? 'Recorded by Entire\'s own hooks, ' + UPLOADS[upload](remote) + '.' : 'Entire is on there, but no hook of Claude Code records it.';
}
// A place says where checkpoints go only while murmur records: compare stores "as-is" for every repository it never set up.
function where(r, mode) {
  if (mode !== 'record') return own(r.own);
  return r.place === 'as-is' ? 'Set up by somebody else, murmur changes nothing there. ' + own(r.own) : 'Its ' + goes(r) + '.';
}
function lastUpload(u) {
  const sent = ['uploaded', 'changed'].filter((k) => u[k]).map((k) => u[k] + ' ' + k);
  // With nothing named to hold back, the line about what is held says the reason.
  const why = u.why && !(u.held && !u.kinds.length) ? ' Reason: ' + u.why + '.' : '';
  return 'Last upload ' + ago(u.at) + ': ' + (sent.join(', ') || 'nothing sent') + '.' + (u.failed ? ' ' + u.failed + ' failed.' : '') + why;
}
function repoRow(es, r) {
  const out = es.kit.row(r.name, where(r, es.v.mode), null);
  const say = (text, ...kids) => out.append(h('p', { class: 'set-d set-more', text }), ...kids);
  if (r.last) say(lastUpload(r.last));
  if (r.last?.held) {
    say(plural(r.last.held, 'checkpoint', 'checkpoints') + ' held back: ' + (r.last.kinds.join('; ') || r.last.why) + '. To see why, run this in a terminal.',
      h('div', { class: 'set-ctl set-more' }, h('code', { class: 'set-code', text: HELD }), copyBtn('command for ' + r.name, HELD)));
  }
  if (r.lost) say('The last event that did not reach Entire: ' + r.lost.event + ', ' + ago(r.lost.at) + ': ' + r.lost.why + '.');
  return out;
}
function wordsNote(words) {
  if (words === null) return 'Your words in Entire\'s settings cannot be read.';
  if (Array.isArray(words)) return words.length ? 'Your words: ' + words.join(', ') + '.' : null;
  return words ? plural(words, 'word', 'words') + ' of yours. Shown on the computer that runs murmur.' : null;
}
function notes(v) {
  return [
    v.damaged ? 'The setup file is damaged; fix or delete entire.json in the murmur home.' : null,
    v.here && v.mode !== 'off' && v.repos.length ? 'Only these are picked. Change lists the other repositories of your sessions.' : null,
    v.folders.length ? 'Folders: ' + v.folders.join(', ') + '.' : null,
    wordsNote(v.words),
    v.mode === 'record' ? 'Size limit: a session over ' + v.limitMb + ' MB is not passed on any more.' : null,
    ...v.long.map((s) => 'Session ' + s.session + ' is over the size limit of ' + v.limitMb + ' MB (' + s.mb + ' MB): nothing more of it is passed on.'),
    ...v.notBack.map((file) => 'Not put back: ' + file),
    v.here ? null : 'Change these on the computer that runs murmur.',
  ].filter(Boolean).map((text) => h('p', { class: 'set-note', role: 'status', text }));
}
const turnOff = once(async (es) => {
  if (!(await confirmDialog({ title: 'Turn Entire off?', text: 'murmur takes back what it wrote. Checkpoints already made stay.',
    confirmLabel: 'Turn off' }))) return;
  try {
    const { view, problems } = await api('/api/entire/off', { method: 'POST', body: {} });
    es.v = view;
    paint(es);
    if (problems.length) showProblems(problems); else toast('Entire is off');
  } catch (e) { toast(e.message, 'err'); }
});
function buttons(es) {
  const { v, kit } = es;
  if (!v.here || v.damaged) return h('span', { class: 'muted', text: MODES[v.mode][0] });
  const open = () => openEntire(es.v, (view) => { es.v = view; paint(es); });
  return h('div', { class: 'set-ctl' }, h('span', { class: 'muted', text: MODES[v.mode][0] }),
    kit.btn('entire-setup', v.mode === 'off' ? 'Set up' : 'Change', 'Pick the mode and the repositories', open),
    v.mode === 'off' ? null : kit.btn('entire-off', 'Turn off', 'Take back what murmur wrote', () => turnOff(es), 'btn-ghost', 'Turn off Entire'));
}
function paint(es) {
  const { v, card, kit } = es;
  es.drawn = JSON.stringify(v);
  const had = card.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  card.replaceChildren(...[kit.row('Record with Entire', MODES[v.mode][1], buttons(es)),
    v.repos.length ? h('div', { class: 'set-two' }, v.repos.map((r) => repoRow(es, r))) : null, ...notes(v)].filter(Boolean));
  if (had) card.querySelector('[data-k="' + had + '"]')?.focus({ preventScroll: true });
}
async function refresh(es) {
  let v;
  try { v = await api('/api/entire'); } catch (e) {
    if (!es.v) es.card.replaceChildren(es.kit.row('Not available', e.message, null));
    return;
  }
  if (JSON.stringify(v) === es.drawn) return;
  es.v = v;
  paint(es);
}
export function entireSection(kit) {
  const sec = kit.section('Entire');
  const es = { card: sec.lastChild, kit, v: null, drawn: '' };
  return { sec, refresh: () => refresh(es) };
}
