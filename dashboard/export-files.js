/* Writes a report as CSV or JSON, and names the files. No DOM: the dashboard and `murmur export` use it. */

/** Whether a spreadsheet would run a cell that begins like this: the one rule, for a copied table and a CSV file. */
export const runs = (text) => /^[=+@\t\r-]/.test(text);

const clocks = new Map();
function clock(zone) {
  if (!clocks.has(zone)) {
    clocks.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  return clocks.get(zone);
}
// As the broker words a file (src/files.ts).
export const sizeText = (n) => (n < 1024 ? n + ' B' : n < 1024 ** 2 ? Math.round(n / 1024) + ' KB' : Math.round(n / 1024 ** 2 * 10) / 10 + ' MB');
export const wordOf = (type) => (type.startsWith('image/') ? 'picture' : type === 'application/pdf' ? 'PDF' : type === 'text/plain' ? 'text' : 'file');
/** The files of a message by name, type and size; their content is not exported. */
export const fileList = (files) => files.map((f) => f.name + ' (' + wordOf(f.type) + ', ' + sizeText(f.size) + ')').join(', ');

/** ms since 1970 as that zone's clock shows it, with its distance from UTC: 2026-12-25T10:00:00.000+01:00. */
export function iso(ms, zone) {
  const p = Object.fromEntries(clock(zone).formatToParts(ms).map((x) => [x.type, x.value]));
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const off = Math.round((local - Math.floor(ms / 1000) * 1000) / 60000);
  const two = (n) => String(n).padStart(2, '0');
  const at = (off < 0 ? '-' : '+') + two(Math.floor(Math.abs(off) / 60)) + ':' + two(Math.abs(off) % 60);
  const milli = String(((ms % 1000) + 1000) % 1000).padStart(3, '0');
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second + '.' + milli + at;
}
/** A row with its times written out; null stays null. */
const timed = (sheet, row, zone) => row.map((v, i) => (v !== null && sheet.columns[i].type === 'time' ? iso(v, zone) : v));

function field(v) {
  if (v === null) return '';
  // Numbers never get the mark. A NUL ends the text for most readers of a CSV.
  const text = typeof v === 'string' ? (runs(v) ? "'" : '') + v.replaceAll('\0', '\uFFFD') : String(v);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
/** RFC 4180, with the byte order mark a spreadsheet needs to read UTF-8. */
export function toCsv(sheet, zone = 'UTC') {
  const rows = [sheet.columns.map((c) => c.name), ...sheet.rows.map((r) => timed(sheet, r, zone))];
  return '\uFEFF' + rows.map((r) => r.map(field).join(',') + '\r\n').join('');
}
export function toJson(report) {
  const { zone = 'UTC' } = report;
  // A chart's narrow drawing is for the page alone.
  const parts = report.parts.map((p) => (p.kind === 'sheet' ? { ...p, rows: p.rows.map((r) => timed(p, r, zone)) } : { ...p, narrow: undefined }));
  // The messages and threads of a conversation carry these two.
  const times = (key, v) => ((key === 'createdAt' || key === 'stateAt') && typeof v === 'number' ? iso(v, zone) : v);
  return JSON.stringify({ murmur: report.version, format: 1, madeAt: iso(report.madeAt, zone), title: report.title, parts }, times, 2) + '\n';
}
const NAME_MAX = 80;
/** murmur-<what>-<date>.<ext>: only a-z, 0-9 and -, at most 80 characters, the day as the zone has it. */
export function fileName(what, ext, madeAt, zone = 'UTC') {
  const tail = '-' + iso(madeAt, zone).slice(0, 10) + '.' + ext;
  const slug = what.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '');
  return 'murmur-' + (slug.slice(0, NAME_MAX - 'murmur-'.length - tail.length).replace(/-$/, '') || 'export') + tail;
}
