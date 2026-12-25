/* The numbers of the usage answer, as Overview and Usage show them. */
import { runs } from './export-files.js';
import { SHORT } from './format.js';

/** The broker counts in characters; four are about one token. The one place that says so. */
export const tokens = (chars) => Math.round(chars / 4);
export const short = SHORT.format;
/* A session names its own model: text that a spreadsheet would run, or that would swallow the cells after it, gets the mark for plain text. */
function cell(v) {
  const text = String(v ?? '').replace(/\s+/g, ' ');
  const bare = text.replace(/^ /, '');
  return typeof v === 'string' && (bare[0] === '"' || runs(bare)) ? "'" + text : text;
}
/** Rows as a spreadsheet takes them: a tab between cells, an empty cell where nothing was reported. */
export const sheet = (rows) => rows.map((r) => r.map(cell).join('\t')).join('\n');
/** New tokens per day (null: nobody reported that day), their sum, and what murmur left out after its own cost. */
export function usageSums(u) {
  const days = u.days.map((d) => d.fresh);
  const reported = days.filter((v) => v !== null);
  const l = u.left;
  return { days, fresh: reported.length ? reported.reduce((a, b) => a + b, 0) : null, left: tokens(l.lookup + l.card + l.shortened - l.own) };
}
