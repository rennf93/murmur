/* Characters as tokens, and the same conversations moved other ways: the Usage page and an export count both here. No DOM. */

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
