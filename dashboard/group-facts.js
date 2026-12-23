/* What the pages say about a group: what is open in it, and who could join it. */

/** The threads that wait; a broker that does not count them gives the unanswered messages. */
export const unsettled = (g) => (g.waiting === undefined ? { n: g.unanswered, word: 'unanswered', label: 'Unanswered' }
  : { n: g.waiting, word: 'waiting', label: 'Waiting' });

const RUNNING = ['busy', 'idle', 'online'];
const placeOf = (p) => (p && p.cwd ? (p.machine || '') + ' ' + p.cwd : null);

/** Running sessions that are in no group and work where a member does. */
export function addable(peers, groups, members) {
  const places = new Set(peers.filter((p) => members.includes(p.handle)).map(placeOf).filter(Boolean));
  const taken = new Set(groups.flatMap((g) => g.members));
  return peers.filter((p) => !p.isOwner && !p.archived && !taken.has(p.handle) && RUNNING.includes(p.presence) && places.has(placeOf(p)));
}

/** What a button of the group's head puts over a kept draft: "Message group" must not send into a topic typed before. */
export function composerPreset(newThread) {
  if (newThread === undefined) return {};
  return newThread ? { newTopic: true } : { newTopic: false, topic: '' };
}

/** A thread's own group (null: none; undefined: the broker does not say) and the other groups it was sent to. */
export const headGroups = (own, sent) => ({ own, sent: sent.filter((n) => n !== own) });
