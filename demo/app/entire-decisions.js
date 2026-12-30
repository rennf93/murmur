/* What the Entire page offers on a review, and the words for it. What may be done is Entire's word (`may`). No DOM. */

const ON_REVIEW = [['approve', 'approve', 'Approve'], ['withdraw', 'withdraw', 'Withdraw approval'], ['request', 'request_changes', 'Request changes'],
  ['ready', 'ready', 'Mark ready'], ['merge', 'merge', 'Merge']];

const met = (g) => !g.blocking || g.state === 'passed' || g.state === 'skipped';
const approvalMissing = (v) => v.stop?.key === 'approvals' && v.gates.every((g) => g.key === 'approvals' || met(g));

/** The buttons of a review, in their order. Approve is the main one when an approval is all that is missing; Merge never is. */
export const buttonsOf = (v) => (v.head === null ? [] : ON_REVIEW.filter(([may]) => v.may[may])
  .map(([, what, label]) => ({ do: what, label, main: what === 'approve' && approvalMissing(v) })));

/** Why an open review has no button, or null. With `auto` the page says so in any case. */
export const whyNone = (v) => (v.status !== 'open' || v.head === null || v.auto || v.past || buttonsOf(v).length ? null
  : 'This account can decide nothing here.');

/** What was on screen when the owner pressed: the server sends nothing if any of it has changed. */
export const seenOf = (v) => ({ head: v.head, base: v.base, into: v.into, beneath: (v.beneath ?? []).map((c) => c.number) });

export const mergeLabel = (v) => (v.beneath?.length ? 'Merge all ' + (v.beneath.length + 1) : 'Merge');

/** The session that gets a changes request: the first that made a commit and that murmur knows. */
export const madeBy = (v) => v.made.list?.find((m) => m.handle)?.handle ?? null;

const DONE = { approve: 'Approved.', withdraw: 'Approval withdrawn.', request_changes: 'Changes requested.', ready: 'Marked ready.', resolve: 'Resolved.',
  dismiss: 'Dismissed.', reopen: 'Reopened.' };
export const UNSURE = 'Entire has not answered. It may have done it.';

/** The line that says what a press came to. `trouble`: what the rest is said with. `name`: a session's name from its handle. */
export function resultSays(what, v, done, trouble, name) {
  if (done.ok) {
    const did = what === 'merge' ? 'Merged into ' + (done.into ?? v.into) + '.' : DONE[what];
    if (done.told === undefined) return did;
    return did + ' ' + (done.told === null ? 'No session was told.' : name(done.told) + ' was told.');
  }
  if (done.unsure) return UNSURE;
  if (done.why === 'moved') {
    if (done.head === null) return 'The branch has no commit any more.';
    return 'The branch moved' + (done.head ? ' to ' + done.head.slice(0, 7) : '') + ' since you looked. Nothing was decided.';
  }
  if (done.why === 'changed') return 'It changed since you looked. Nothing was decided.';
  if (done.why === 'busy') return 'Another decision on it is under way. Nothing was sent.';
  if (done.why === 'merging') return 'It is being merged already.';
  return trouble(done);
}
