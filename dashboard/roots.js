/* The conversations of a thread: the facts the column and the conversation beside it read. No DOM, no imports. */

/** What an address asks for beside the thread: a message (m) or a conversation (c). Chat says it in the path, a page that borrows the view after the `?`. */
export function wantedOf(page, args, query) {
  const of = (letter) => {
    const found = page === 'chat' ? new RegExp('^' + letter + '(\\d+)$').exec(args[1] || '') : /^(\d+)$/.exec(query[letter] || '');
    return found ? Number(found[1]) : null;
  };
  return { m: of('m'), c: of('c') };
}
/** A new message starts a conversation of its own. */
const ASKS = ['question', 'action', 'blocker'];
const asksOwner = (m, owner) => ASKS.includes(m.kind) && !m.everyone && m.sender !== owner && (m.deliveries || []).some((d) => d.recipient === owner);
export const newRoot = (m, owner) => ({ ...m, replies: 0, lastReplyAt: null, repliers: [], waitsFor: asksOwner(m, owner) ? [owner] : [] });
/** What a row says once one more reply is under it. */
export function withReply(row, m, owner) {
  const waits = asksOwner(m, owner) ? [...new Set([...row.waitsFor, owner])] : row.waitsFor;
  return { replies: row.replies + 1, lastReplyAt: m.createdAt, repliers: [m.sender, ...row.repliers.filter((x) => x !== m.sender)],
    // An answer of the owner's is what takes them off.
    waitsFor: m.sender === owner ? waits.filter((x) => x !== owner) : waits };
}
/** Whom a conversation's box answers: the newest message that waits, else the newest from somebody else, else its first. */
export function replyTarget(list, owner, waiting) {
  const back = list.slice().reverse();
  return back.find(waiting) || back.find((m) => m.sender !== owner) || list[0] || null;
}
/** A reply that answers another reply says which, unless that one stands right above it. */
export function saysTo(list, i) {
  const to = list[i].inReplyTo;
  return !to || i === 0 || to === list[0].id || to === list[i - 1].id ? null : to;
}
export const newDay = (before, m) => !before || new Date(before.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
