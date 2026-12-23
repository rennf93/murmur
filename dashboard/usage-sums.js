/* The numbers of the usage answer, as Overview and Usage show them. */

/** The broker counts in characters; four are about one token. The one place that says so. */
export const tokens = (chars) => Math.round(chars / 4);
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
export const short = (n) => COMPACT.format(n);
/** New tokens per day (null: nobody reported that day), their sum, and what murmur left out after its own cost. */
export function usageSums(u) {
  const days = u.days.map((d) => d.fresh);
  const reported = days.filter((v) => v !== null);
  const l = u.left;
  return { days, fresh: reported.length ? reported.reduce((a, b) => a + b, 0) : null, left: tokens(l.lookup + l.card + l.shortened - l.own) };
}
