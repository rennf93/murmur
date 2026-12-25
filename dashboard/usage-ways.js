/* What the Usage page and an export both count and say: tokens, the sums, the other ways and murmur against SendMessage. No DOM. */

/** The broker counts in characters; four are about one token. The one place that says so. */
export const tokens = (chars) => Math.round(chars / 4);

/** What each way moves, in characters read and written: [name, label, characters]. An older broker counts nothing written. */
export function ways(o) {
  const written = o.written ?? 0;
  return [
    ['murmur', 'With murmur', o.murmur + written],
    ['once', 'With SendMessage, one message for each reader', o.once + (o.copied ?? 0)],
    ['last50', 'A shared log, last 50 messages read each time', o.last50 + written],
    ['whole', 'The whole conversation read each time', o.whole + written],
  ];
}

/** What was reported, added up: null where nobody reported, never 0. */
export const sum = (list) => list.reduce((a, b) => (b == null ? a : (a || 0) + b), null);
/** New tokens per day (null: nobody reported that day), their sum, and what murmur left out after its own cost. */
export function usageSums(u) {
  const days = u.days.map((d) => d.fresh);
  const l = u.left;
  return { days, fresh: sum(days), left: tokens(l.lookup + l.card + l.shortened - l.own) };
}

/* format.js needs a window, so the words of a number and a time are made here as it makes them. */
const NF = new Intl.NumberFormat('en');
const counted = (n, one, many) => NF.format(n) + ' ' + (n === 1 ? one : many);
const DAY = 86400000;

/** How long a message waited: seconds, minutes, hours, then whole days. */
export function lasted(ms) {
  if (ms >= DAY) return Math.floor(ms / DAY) + 'd';
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 60) return s + 's';
  return s < 3600 ? Math.floor(s / 60) + 'm' : Math.floor(s / 3600) + 'h';
}

/** The first line of "murmur or SendMessage". rows: those of rowsOf. */
export function headline(v, rows) {
  if (!v.copies) return 'No messages between sessions in this time.';
  if (v.tools) {
    return 'SendMessage could not have made ' + NF.format(v.tools) + ' of these ' + counted(v.copies, 'delivery', 'deliveries')
      + ': one side was not Claude Code.';
  }
  if (v.copies > v.messages) {
    return 'The same messages would have taken ' + NF.format(v.copies) + ' calls of SendMessage. murmur took ' + NF.format(v.messages) + '.';
  }
  return rows.length ? 'SendMessage could have carried these messages, but not what is listed here.'
    : 'Nothing in this time that SendMessage could not have done.';
}

/** Its rows that are not zero: [what happened, the number shown, the whole murmur cell, SendMessage, what opens]. */
export function rowsOf(v) {
  const words = (n, one, many) => (n === 1 ? one : many);
  const open = v.asked - v.answered;
  // What happened, the number that decides the row, the number shown, the rest of the murmur cell, SendMessage, what opens.
  return [
    ['To or from another tool', v.tools, v.tools, words(v.tools, ' delivery', ' deliveries'),
      'None: it only reaches Claude Code sessions', 'tools'],
    ['One message, several readers', v.copies > v.messages, v.messages, words(v.messages, ' message', ' messages') + ', each written once',
      NF.format(v.copies) + ' calls, one for each reader', 'copies'],
    ['News that needs no answer', v.quiet, v.quiet,
      words(v.quiet, ' one-line card, and no session was started for it', ' one-line cards, and no session was started for them'),
      'Each one starts a turn in an idle session', 'quiet'],
    ['The other session was away', v.waited, v.waited,
      words(v.waited, ' message', ' messages') + ' waited for it, the longest ' + lasted(v.longestMs), 'Only a running session can be reached', 'waited'],
    ['Questions', v.asked, v.answered, ' of ' + NF.format(v.asked) + ' answered' + (open ? ', the open ones stay listed' : ''),
      'No list of what is still open', 'asked'],
    ['Looking something up again', v.found, v.found, words(v.found, ' time', ' times') + ', from the shared threads',
      'Each session has only its own transcript', 'found'],
  ].filter((r) => r[1]).map(([what, , n, rest, other, name]) => [what, n, NF.format(n) + rest, other, name]);
}
