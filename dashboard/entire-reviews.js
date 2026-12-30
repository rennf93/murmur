/* What the Entire page says about reviews: which need the owner, how they are grouped, what stops one. No DOM. */

/** The oldest message of one of these sessions that waits for the owner (`owed`: store.js, oldest first). */
export const askOf = (sessions, owed) => owed.find((m) => sessions.includes(m.sender)) ?? null;

/** Those that wait for the owner: an approval is all that is missing, or one of its sessions has a message that waits on them.
    Never a dependency update: a row of bots would bury the one that matters. */
export const needing = (rows, owed) => rows.filter((r) => r.group !== 'updates').flatMap((row) => {
  const asks = askOf(row.sessions, owed);
  return row.approval || asks ? [{ row, approval: row.approval, asks }] : [];
});

export const waitingUpdates = (rows) => rows.filter((r) => r.group === 'updates' && r.approval).length;

const unlooked = (rows) => rows.filter((r) => r.approval === null).length;

/** Above what needs the owner. `opened`: the groups they opened, looked at like those in progress; nothing is said of the others.
    `searching`: groups with a hit stand open without a look. `updates`: what the title leads over to, when only dependency updates wait.
    Title null: not all of these could be looked at yet, and nothing that is known needs them. */
export function needsHead(rows, need, asking, opened, searching) {
  const mine = rows.filter((r) => r.group === 'progress' || opened.has(r.group));
  const n = unlooked(mine);
  const shut = unlooked(rows) - n;
  const note = n ? (asking ? 'Still looking at ' + n + ' of ' + mine.length + '.' : n + ' could not be looked at.')
    : shut ? 'Not looked at yet: ' + shut + (searching ? '. Clear the search and open' : ' in the closed groups. Open') + ' a group to look.' : null;
  const w = need || note ? 0 : waitingUpdates(rows);
  const updates = !w ? null : (w === 1 ? 'one dependency update that waits' : w + ' dependency updates that wait') + ' for your approval';
  const moving = rows.some((r) => r.group === 'progress');
  const calm = shut ? (moving ? 'Nothing in progress needs you' : 'Nothing is in progress') : 'Nothing needs you' + (w ? ', except' : '');
  return { title: need ? 'Needs you' : n ? null : calm, note, updates };
}

export const keyOf = (r) => r.owner + '/' + r.repo + '/' + r.number;
/** A review as people name it: the repository and the pull request's number. */
export const nameOfReview = (r) => r.repo + (r.pr ? ' ' + r.pr : ', Entire ' + r.number);

/** Every word is in the title, the repository or one of the two numbers. */
export function matches(row, words) {
  const hay = [row.title, row.owner + '/' + row.repo, row.pr, row.number].join(' ').toLowerCase();
  return words.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

export const GROUPS = [['progress', 'In progress'], ['quiet', 'Quiet for two weeks or more'], ['updates', 'Dependency updates']];

/** The groups without those listed on top. The last two are shut until opened, or while the search finds something in them. */
export function sections(rows, top, words, opened) {
  const above = new Set(top.map((n) => keyOf(n.row)));
  const q = words.trim();
  return GROUPS.map(([id, title]) => {
    const all = rows.filter((r) => r.group === id && !above.has(keyOf(r)));
    const hits = q ? all.filter((r) => matches(r, q)) : all;
    // Only updates can still wait here: the others that do are on top.
    const list = [...hits].sort((a, b) => !!b.approval - !!a.approval);
    return { id, title, rows: list, open: id === 'progress' || (q ? list.length > 0 : opened.has(id)) };
  });
}

export const gateName = (key) => (key ? key[0].toUpperCase() + key.slice(1).replace(/_/g, ' ') : 'A gate');

/** The gates to show: none at all once a review is merged or closed. */
export const gatesOf = (review) => (review.status === 'open' ? review.gates : null);

/** The one sentence on what stops a merge. */
export function stopSays(review) {
  if (review.status !== 'open') return 'This review is ' + (review.status || 'not open') + '.';
  if (!review.head) return 'The branch has no commit yet.';
  const stop = review.stop;
  if (!stop) return review.into && review.into !== review.base ? 'Ready to merge into ' + review.into + '.' : 'Ready to merge.';
  if (stop.why === 'draft') return 'It is still a draft.';
  if (stop.why === 'conflict') return 'It conflicts with ' + (review.base || 'its base branch') + '.';
  if (stop.why === 'github') return 'GitHub refuses the merge: ' + review.github;
  const failed = review.gates.find((g) => g.key === stop.key)?.state === 'failed';
  if (stop.key === 'approvals' && !failed) return 'An approval is still missing.';
  return gateName(stop.key) + (failed ? ': failed.' : ': still open.');
}

/** The checkpoints of its commits that are only on this computer. They never stand in the way of a merge. */
export function waitsSay({ waiting, upload }) {
  if (upload === 'off') return 'Its checkpoints stay on this computer: uploading is off for this project.';
  if (waiting === null) return 'No checkout on this computer, so whether checkpoints wait for upload is not known.';
  if (!waiting) return 'No checkpoint waits for upload.';
  return waiting + (waiting === 1 ? ' checkpoint waits' : ' checkpoints wait') + (upload === 'manual'
    ? ' for upload: run entire checkpoint push --all. A git push does not send them.' : ' for the next git push.');
}

/** Why the last try brought nothing new. `since`: how old what is shown is, or empty when nothing is. */
export function troubleSays({ why, text }, since) {
  const kept = since ? ' What you see is from ' + since + '.' : '';
  if (why === 'signed-out') return { text: 'Sign in to Entire: run this on the computer that runs murmur.' + kept, command: 'entire login' };
  if (why === 'missing') {
    return { text: 'Entire was not found on the computer that runs murmur. Install its command, sign in, then press Refresh.', link: 'How to get Entire' };
  }
  if (why === 'slow') return { text: 'Entire has not answered in time.' + kept };
  if (why === 'unknown') return { text: 'Entire answered in a way murmur does not know.' + kept, link: 'Open entire.com' };
  return { text: 'Entire said no: ' + text + '.' + kept };
}

export const ENTIRE = 'https://entire.com/';
export const pullUrl = (r) => (r.pr ? 'https://github.com/' + encodeURIComponent(r.owner) + '/' + encodeURIComponent(r.repo) + '/pull/' + r.pr : null);
/** The review on entire.com, or where Entire gave no address there the list of the owner's reviews. */
export const entireUrl = (r) => (r.url?.startsWith(ENTIRE) ? r.url : ENTIRE + 'gh/' + encodeURIComponent(r.owner) + '/-/trails');
