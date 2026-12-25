/* The numbers of the usage answer, as Overview and Usage show them. */
import { runs } from './export-files.js';
import { SHORT } from './format.js';
import { tokens, usageSums } from './usage-ways.js';

export { tokens, usageSums };
export const short = SHORT.format;
/* A session names its own model: text that a spreadsheet would run, or that would swallow the cells after it, gets the mark for plain text. */
function cell(v) {
  const text = String(v ?? '').replace(/\s+/g, ' ');
  const bare = text.replace(/^ /, '');
  return typeof v === 'string' && (bare[0] === '"' || runs(bare)) ? "'" + text : text;
}
/** Rows as a spreadsheet takes them: a tab between cells, an empty cell where nothing was reported. */
export const sheet = (rows) => rows.map((r) => r.map(cell).join('\t')).join('\n');
