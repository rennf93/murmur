/* "Entire: review murmur 109, in review" elsewhere in murmur. The Entire page leaves the list it has loaded in this tab;
   other places only read it, and never ask Entire. */
const KEY = 'murmur-entire-reviews';
const WORD = { ready: 'ready', in_review: 'in review' };

export function keepReviews(list) {
  if (!list?.value) return;
  const rows = list.value.rows.map(({ owner, repo, number, pr, branch, readiness, sessions }) => ({ owner, repo, number, pr, branch, readiness, sessions }));
  try { sessionStorage.setItem(KEY, JSON.stringify({ at: list.at, rows })); } catch (_) { /* full or refused: no line */ }
}
export function keptReviews() {
  try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (_) { return null; }
}

/** Those of a commit's branch (`repo` owner/name), or of the branches a session worked on. */
export const reviewsFor = (rows, { repo, branch, session }) => rows.filter((r) => (session
  ? r.sessions.includes(session)
  : !!branch && r.branch === branch && (r.owner + '/' + r.repo).toLowerCase() === String(repo).toLowerCase()));

export function lineSays(found) {
  if (!found.length) return null;
  const [r, ...more] = found;
  const word = WORD[r.readiness];
  return { review: r, text: 'review ' + r.repo + ' ' + (r.pr ?? r.number) + (word ? ', ' + word : ''),
    more: more.length ? 'and ' + more.length + ' more' : '' };
}
