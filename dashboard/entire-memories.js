/* What the Entire page says about memories: the words, which buttons, what a decision sends. No DOM. */
import { troubleSays } from './entire-reviews.js';

const TEXT_BYTES = 16 * 1024;

export const shortRepo = (repo) => repo.slice(repo.indexOf('/') + 1);
export const keyOfMemory = (m) => m.repo + '/' + m.id;
export const placesOf = (m) => ['online', 'here'].filter((w) => m[w]);
export const placeSays = (m) => (m.here && m.online ? 'here and online' : m.online ? 'online' : 'here');
/** The one label of a row; an active memory has none. */
export const labelOf = (m) => {
  const word = m.status === 'superseded' ? 'Replaced' : m.status === 'retracted' ? 'Retracted' : null;
  return word && m.stillHere ? word + ' online' : word;
};

/** The search the address holds. */
export const queryOf = ({ q, repo, kind, all }) => ({ q: (q ?? '').trim().slice(0, 300), repo: repo ?? '', kind: kind ?? '', all: all === '1' ? '1' : '' });

/** Where the words go. Nothing until murmur has said whether they do. */
export const egressSays = (told) => (!told ? '' : told.noEgress
  ? 'Asked on this computer only: ENTIRE_BRAIN_NO_EGRESS is set.'
  : 'A search sends its words to Entire, for repositories that have memories online.');
/** Before a search: what it goes over. */
export const startSays = (told) => 'Search the memories of your repositories' + (told?.noEgress ? '.' : ', on this computer and online.');
/** What the rows are, and what stands there without any: nothing where a line above says why. */
export const titleSays = ({ q, repo }) => (q ? 'Found' : repo ? 'Newest' : 'By repository, last commit first');
export const noneSays = ({ q, repo, kind }, { brain, failed }) => (q || repo || kind ? 'Nothing found.' : brain && !failed.length ? 'No memories yet.' : '');
/** The rows of each repository together, in the order in which the repositories came. */
export function byRepo(rows) {
  const groups = new Map();
  for (const m of rows) {
    const key = m.repo.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  return [...groups.values()];
}

export const repositoriesSays = (n) => n + (n === 1 ? ' repository' : ' repositories');
/** The short name of each repository, the whole one where another has the same short name. */
export function namesOf(repos) {
  const short = repos.map(shortRepo);
  return repos.map((repo, i) => (short.indexOf(short[i]) === short.lastIndexOf(short[i]) ? short[i] : repo));
}
/** How old what is open is: asking while one of them is, else the oldest answer. `held`: { got, failed } of each. */
export function askedOf(held) {
  if (held.some((h) => (h.got ? h.got.asking : !h.failed))) return { asking: true };
  return held.map((h) => h.got).filter((g) => g?.at).sort((a, b) => a.at - b.at)[0] ?? null;
}
/** Right of the count: how far it was looked, or that more is coming. */
export const lookedSays = ({ asked, noEgress }, asking) => (asking ? 'Still asking.'
  : repositoriesSays(asked.here) + ' here' + (noEgress ? '' : ' and ' + asked.online + ' online'));

/** What failed: each line for the list, and the one sentence that opens it. */
export function failedSays(failed) {
  if (!failed.length) return null;
  const at = (where) => (where === 'here' ? 'on this computer' : 'online');
  const lines = failed.map((f) => (f.repo ? f.repo + ', ' + at(f.where) : 'Not asked ' + at(f.where)) + ': ' + f.text);
  const n = new Set(failed.map((f) => f.repo).filter(Boolean)).size;
  return { lines, summary: n ? repositoriesSays(n) + ' could not be asked' : 'Not everything could be asked' };
}

/** What may be pressed on an opened memory, as the answer on screen says. `asked`: that answer; `may`: false where a review forbids it. */
export function buttonsOf(asked, may) {
  const v = asked?.value;
  if (!may || !v || asked.asking) return { buttons: [] };
  const m = v.memory;
  // The half of a decision that is still open. A replacement online reaches this computer with Brain's next sync.
  const half = m.stillHere ? m.status === 'retracted' && 'retractHere' : m.rewritten && 'retractOld';
  if (!half && m.status !== 'active') return { buttons: [] };
  if (v.unsure.length) {
    const link = v.unsure.includes('online');
    return { buttons: [], note: link && v.noEgress ? 'Change it on Entire.' : 'Could not look everywhere it may be. Refresh before you change it.', link };
  }
  return { buttons: half ? [half] : [m.online && !m.kept && 'keep', 'replace', 'retract'].filter(Boolean) };
}
export const unsureSays = ({ unsure, noEgress }) => unsure.map((w) => (w === 'here' ? 'Could not look on this computer.'
  : noEgress ? 'Entire is not asked on this computer: ENTIRE_BRAIN_NO_EGRESS is set.' : 'Could not look online.'));

/** The request of one press: what the answer on screen says about the memory, never more places than that. */
export const decision = (what, m, text) => ({ do: what, repo: m.repo, id: m.id, at: placesOf(m), ...(what === 'replace' ? { text } : {}) });

const whereSays = (m) => (m.here && m.online ? 'It is on this computer and online.' : m.online ? 'It is online.' : 'It is on this computer.');
export function windowOf(what, m) {
  if (what === 'retract') {
    return { title: 'Retract this memory?', text: whereSays(m) + ' This cannot be undone. It stays readable.', confirmLabel: 'Retract', danger: true };
  }
  const more = !m.online ? ' Brain on this computer keeps no link between the two.' : m.here ? ' This computer follows at Brain\'s next sync.' : '';
  return { title: 'Replace this memory?', text: whereSays(m) + more, confirmLabel: 'Replace', danger: false };
}

/** Whether the new text can be sent, and if it is too long, that. */
export function newText(old, text) {
  const t = text.trim();
  if (new TextEncoder().encode(t).length > TEXT_BYTES) return { ok: false, says: 'Too long: a memory takes 16 KB at most.' };
  return { ok: t !== '' && t !== old.trim(), says: '' };
}

const DONE = { keep: 'Kept.', replace: 'Replaced.', retract: 'Retracted.' };
const UNANSWERED = 'Entire has not answered. It may have done it.';
/** The line at the memory after a press. `answer`: the server's; `error`: when murmur itself gave none; `at`: the places asked. */
export function doneSays(what, answer, error, at = []) {
  // A refusal of the request itself (4xx) sent nothing; anything else may have done it.
  if (error) return { text: error.status >= 400 && error.status < 500 ? error.message : UNANSWERED };
  if (answer.ok) return { text: DONE[what] };
  if (answer.half === 'online') return { text: 'Retracted online. On this computer it failed: ' + answer.text + '.' };
  if (answer.half === 'new') return { text: 'The new text is written. The old one could not be retracted: ' + answer.text + '.' };
  if (answer.why === 'busy') return { text: 'Another decision on it is under way. Nothing was sent.' };
  if (answer.unsure) return { text: UNANSWERED };
  // Only Entire's service was not asked then.
  if (answer.why === 'refused' && at.join() === 'here') return { text: 'On this computer it failed: ' + answer.text + '.' };
  const { text, command } = troubleSays(answer, '');
  return { text: command ? text + ' ' + command : text };
}

/** Two questions at once can be answered in the wrong order. */
export const older = (got, have) => have?.at > (got.at ?? Infinity);

/** Its buttons work again: the press is answered, and an answer of the memory newer than the one it was pressed on is on screen. */
export const settled = (press, asked) => press.done && !!asked && !asked.asking && asked.at > press.at;
