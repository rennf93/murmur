/* What the Entire page says about the agents: the headline, the cells, the sentences. No DOM. */

export const MARKS = {
  checkpoints: () => 'Some commits have no checkpoint. Is Entire on in every session\'s folder?',
  setup: () => 'Entire is not set up in this project.',
  waiting: (r) => 'The checkpoints that wait go up ' + (r.upload === 'manual'
    ? 'when you run entire checkpoint push --all, not with a git push.' : 'with the next git push.'),
  memories: () => 'Commits, but no new memory in 7 days. Tell the agents to record what lasts.',
};
export const marksSay = (r) => r.marks.map((m) => MARKS[m](r)).join(' ');

/** In a cell whose answer has not come yet. */
export const ASKING = 'asking';

/** With uploading off nothing waits: it stays on this computer on purpose. Without Entire there is nothing to say. */
export function waitingSays(r) {
  if (r.marks.includes('setup')) return '-';
  if (r.asking) return ASKING;
  return r.upload === 'off' ? 'kept here' : r.waiting === null ? 'not known' : String(r.waiting);
}

const repositories = (n) => n + (n === 1 ? ' repository' : ' repositories');

/** Those that need a look first, else as the server has them. While rows still fill, none moves. */
export const ordered = (repos) => (repos.some((r) => r.asking) ? [...repos] : [...repos].sort((a, b) => (b.marks.length > 0) - (a.marks.length > 0)));

/** `null` is not known, and nothing that is not known looks right. */
export function headline({ repos, failed }) {
  const n = repos.length;
  const unread = failed.some((f) => f.repo !== '');
  if (!n) return unread ? 'No repository could be read.' : 'No commits of yours in the last 7 days.';
  const asking = repos.filter((r) => r.asking).length;
  if (asking) return 'Still asking about ' + asking + ' of ' + repositories(n) + '.';
  const bad = repos.filter((r) => r.marks.length).length;
  if (bad) return bad + ' of ' + repositories(n) + (bad === 1 ? ' needs a look.' : ' need a look.');
  return unread || repos.some((r) => r.waiting === null || r.memories === null)
    ? 'Nothing looks wrong in what could be read of ' + repositories(n) + '.'
    : 'Everything looks right in ' + repositories(n) + '.';
}

// Rounded down, so a marked repository never reads as 90%.
export const percent = (r) => Math.floor((r.recorded * 100) / r.commits) + '%';

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export function memoriesSays(m, asking) {
  if (asking) return ASKING;
  return m === null ? 'not known' : m.added + (m.since ? ' since ' + DAY.format(Date.parse(m.since)) : '');
}

/** Null when there is a time to show. Brain that said nothing is not Brain that was never asked. */
export const askedSays = (r) => (r.asking ? ASKING : r.asked !== null ? null : r.memories === null ? 'not known' : 'never');

export const inSays = (repos) => (repos.length === 1 ? 'in ' + repos[0] : 'in ' + repositories(repos.length));
