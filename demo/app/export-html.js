/* Writes a report as one HTML file that opens from disk, without a script and without the network. */
import { fileList, iso } from './export-files.js';
import { read } from './prose.js';

const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '\0': '\uFFFD' };
/** The one way a value gets into the page. */
export const esc = (v) => String(v).replace(/[&<>"'\0]/g, (c) => ENTITY[c]);
const when = (ms, zone) => esc(iso(ms, zone).replace('T', ' ').replace(/\.\d+/, ' '));
const tag = (name, inside, attrs = '') => '<' + name + attrs + '>' + inside + '</' + name + '>';
const cls = (name) => ' class="' + name + '"';

const CSS = `:root{--bg:#fafafb;--card:#fff;--sunken:#f2f3f5;--line:#e4e5e9;--fg:#16181d;--fg2:#4a4e58;--accent:#3448b4;color-scheme:light dark}
@media screen and (prefers-color-scheme:dark){:root{--bg:#0d0e11;--card:#15171c;--sunken:#101216;--line:#2b2e36;--fg:#f1f2f5;--fg2:#b4b8c2;--accent:#8ea0f5;
}.c-bg{fill:#15171c}.c-fg{fill:#f1f2f5}.c-muted{fill:#b4b8c2}.c-bar{fill:#8ea0f5}.c-less{fill:#e9a066}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/22px ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:880px;margin:0 auto;padding:16px}
h1{font-size:20px;line-height:28px}h2{font-size:16px;margin:24px 0 8px}
a{color:var(--accent)}
.muted,.facts,.head{color:var(--fg2)}
.msg{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px;margin:8px 0}
.head{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline}.head b{color:var(--fg)}
.facts{font-size:12px;margin:4px 0}
.badge{border:1px solid var(--line);border-radius:6px;padding:0 6px;font-size:12px}
.part{border-top:2px dashed var(--line);padding-top:8px}
.prose>*{margin:10px 0 0}.prose p,.prose li{white-space:pre-line}.hd{font-weight:600}.tag{color:var(--accent)}
ol,ul{padding-left:48px}
code{font:12.5px ui-monospace,Menlo,monospace;background:var(--sunken);border-radius:5px;padding:1px 4px}
pre{background:var(--sunken);border:1px solid var(--line);border-radius:8px;padding:10px;white-space:pre-wrap;margin:0}pre code{padding:0}
.info{font-size:12px;color:var(--fg2)}
blockquote{margin:10px 0 0;border-left:3px solid var(--line);padding-left:12px;color:var(--fg2)}
table{width:100%;border-collapse:collapse;background:var(--card)}
th,td{border:1px solid var(--line);padding:4px 6px;text-align:left;vertical-align:top;white-space:pre-wrap}
.r{text-align:right}
th{font-size:12px;overflow-wrap:normal}td{overflow-wrap:break-word}td.long{overflow-wrap:anywhere}td.t{min-width:12ch}.narrow{display:none}
main.broad{max-width:1200px}.broad>:not(table){max-width:848px}
@media print,screen and (max-width:1199px){.cards thead{display:none}.cards,.cards tbody,.cards tr,.cards td{display:block}
.cards tr{margin:0 0 8px;border:1px solid var(--line)}
.cards td,.cards td.r{border:0;text-align:left}.cards td[data-l]::before{content:attr(data-l) ": ";color:var(--fg2)}}
figure{margin:0}svg{max-width:100%;height:auto}
@media screen and (max-width:679px){main{padding:8px}ol,ul{padding-left:36px}thead{display:none}table,tbody,tr,td{display:block}
tr{margin:0 0 8px;border:1px solid var(--line)}td,td.r{border:0;text-align:left}td[data-l]::before{content:attr(data-l) ": ";color:var(--fg2)}}
@media screen and (max-width:599px){.wide{display:none}.narrow{display:block}}
@media (min-width:600px){td.t{white-space:nowrap}}
@media print{body{background:#fff}table{font-size:12px;line-height:18px}th{font-size:10px}th,td{padding:3px}
main{max-width:none;padding:0}.msg,tr,figure,pre{break-inside:avoid}h2{break-after:avoid}}`;

/** Where a reference leads: inside this file when what it names is in it, else it stays text. */
const ref = (there, id, text) => (there.has(id) ? tag('a', esc(text), ' href="#' + esc(text[0] + id) + '"') : esc(text));

function part(p, seen) {
  if (typeof p === 'string') return esc(p);
  if (p.type === 'code') return tag('code', esc(p.text));
  if (p.type === 'path') return tag('code', esc(p.text), cls('path'));
  if (p.type === 'strong') return tag('strong', kids(p.kids, seen));
  if (p.type === 'tag') return tag('strong', esc(p.text), cls('tag'));
  return ref(p.type === 'message' ? seen.messages : seen.threads, p.id, p.text);
}
const kids = (list, seen) => list.map((p) => part(p, seen)).join('');

function block(b, seen) {
  if (b.type === 'code') return (b.info ? tag('div', esc(b.info), cls('info')) : '') + tag('pre', tag('code', esc(b.text)));
  if (b.type === 'quote') return tag('blockquote', blocks(b.blocks, seen));
  if (b.type === 'list') {
    const items = b.items.map((li) => tag('li', kids(li.kids, seen), li.value === undefined ? '' : ' value="' + esc(li.value) + '"'));
    return tag(b.ordered ? 'ol' : 'ul', items.join(''));
  }
  return tag('p', kids(b.kids, seen), b.type === 'hd' ? cls('hd') : '');
}
const blocks = (tree, seen) => tree.map((b) => block(b, seen)).join('');

const who = (talk, handle) => {
  // constructor is a handle like any other, and no name of its own may be listed for it.
  const name = Object.hasOwn(talk.names, handle) ? talk.names[handle] : undefined;
  return name && name !== handle ? tag('b', esc(name)) + ' ' + tag('span', esc(handle)) : tag('b', esc(handle));
};
/** What a message answers and replaces, who got it and what it points to. */
function facts(m, talk, seen) {
  const message = (id) => ref(seen.messages, id, 'm' + id);
  const by = talk.replaced[m.id];
  const got = (m.deliveries || []).map((d) => esc(d.recipient) + ' (' + esc(d.state) + ')').join(', ');
  return [
    m.inReplyTo === null ? '' : 'Answers ' + message(m.inReplyTo),
    m.supersedes === null ? '' : 'Replaces ' + message(m.supersedes),
    by === undefined ? '' : tag('strong', 'Replaced by ' + message(by)),
    got && 'To ' + got,
    m.references.length ? 'References: ' + m.references.map(esc).join(', ') : '',
    m.files ? 'Files: ' + esc(fileList(m.files)) : '',
  ].filter(Boolean).join(' \u00b7 ');
}
function message(m, talk, seen, zone) {
  const badge = (v) => (v ? tag('span', esc(v), cls('badge')) : '');
  const marks = badge(m.kind) + badge(m.verdict) + badge(m.pinned && 'pinned');
  const head = who(talk, m.sender) + ' ' + tag('time', when(m.createdAt, zone)) + ' ' + tag('span', 'm' + esc(m.id)) + marks;
  const names = talk.tags ? new Set([...Object.keys(talk.names), ...talk.groups]) : null;
  return tag('article', tag('div', head, cls('head')) + tag('div', facts(m, talk, seen), cls('facts'))
    + tag('div', blocks(read(m.body, names), seen), cls('prose')), cls('msg') + ' id="m' + esc(m.id) + '"');
}
function conversation(talk, seen, zone, heading) {
  const threads = talk.threads.map((t, i) => {
    const before = talk.threads[i - 1];
    const joint = before ? tag('p', 'Part ' + (i + 1) + ': thread t' + esc(t.threadId) + ' goes on from thread t' + esc(before.threadId), cls('part')) : '';
    const about = ['t' + t.threadId, t.name !== talk.title && t.name, t.group && '@' + t.group, t.state].filter(Boolean).map(esc).join(' \u00b7 ');
    return joint + tag('p', about, cls('muted') + ' id="t' + esc(t.threadId) + '"') + t.messages.map((m) => message(m, talk, seen, zone)).join('');
  });
  const inside = talk.subthreads.map((s) => tag('li', ref(seen.threads, s.threadId, 't' + s.threadId) + ' ' + esc(s.title)));
  return (talk.title === heading ? '' : tag('h2', esc(talk.title))) + threads.join('')
    + (inside.length ? tag('h2', 'Threads that began inside it') + tag('ul', inside.join('')) : '');
}
// Only a name export itself made can be a link, so no address comes out of a message.
const FILE = /^[a-z0-9-]+\.(html|json|csv)$/;
const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });
const RIGHT = new Set(['number', 'id']);
// Where no value means that nobody reported one; elsewhere there is just none.
const REPORTED = new Set(['New', 'From cache', 'Model', 'Client']);
function cell(v, { name, type }, zone) {
  if (v === null) return REPORTED.has(name) ? tag('span', 'not reported', cls('muted')) : '';
  if (type === 'time') return when(v, zone);
  if (type === 'number') return esc(grouped.format(v));
  if (type === 'file' && FILE.test(v)) return tag('a', esc(v.slice(v.lastIndexOf('.') + 1).toUpperCase()), ' href="' + esc(v) + '"');
  return esc(v);
}
// More columns than fit on paper or in a small window.
const isBroad = (part) => part.kind === 'sheet' && part.columns.length > 8;
function table(sheet, zone, heading) {
  const head = sheet.columns.map((c) => tag('th', esc(c.name), RIGHT.has(c.type) ? cls('r') : '')).join('');
  // A path or an id may break anywhere, so that it does not push the table out of the window; a short word stays whole.
  const look = (type, v) => (RIGHT.has(type) ? cls('r') : type === 'time' ? cls('t') : type !== 'file' && /\S{17}/.test(v) ? cls('long') : '');
  const rows = sheet.rows.map((r) => tag('tr', r.map((v, i) => tag('td', cell(v, sheet.columns[i], zone),
    look(sheet.columns[i].type, v) + (sheet.columns[i].type === 'file' ? '' : ' data-l="' + esc(sheet.columns[i].name) + '"'))).join('')));
  const grid = () => tag('table', tag('thead', tag('tr', head)) + tag('tbody', rows.join('')), isBroad(sheet) ? cls('cards') : '');
  return (sheet.title === heading ? '' : tag('h2', esc(sheet.title))) + (sheet.note ? tag('p', esc(sheet.note), cls('muted')) : '')
    + (rows.length ? grid() : tag('p', 'Nothing.', cls('muted')));
}
function figure(chart) {
  // The SVG is export-charts.js's own, which escapes what goes into it.
  const drawn = chart.narrow ? tag('div', chart.svg, cls('wide')) + tag('div', chart.narrow, cls('narrow')) : chart.svg;
  return tag('h2', esc(chart.title)) + (chart.note ? tag('p', esc(chart.note), cls('muted')) : '') + tag('figure', drawn);
}
export function toHtml(report) {
  const { zone = 'UTC' } = report;
  const threads = report.parts.filter((p) => p.kind === 'talk').flatMap((p) => p.threads);
  const seen = { threads: new Set(threads.map((t) => t.threadId)), messages: new Set(threads.flatMap((t) => t.messages.map((m) => m.id))) };
  const body = report.parts.map((p) => {
    if (p.kind === 'talk') return conversation(p, seen, zone, report.title);
    return p.kind === 'chart' ? figure(p) : table(p, zone, report.title);
  });
  const broad = report.parts.some(isBroad);
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">\n'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">\n'
    + '<meta name="referrer" content="no-referrer">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + tag('title', esc(report.title)) + '\n' + tag('style', CSS) + '\n</head><body><main' + (broad ? cls('broad') : '') + '>\n' + tag('h1', esc(report.title))
    + tag('p', 'Made ' + when(report.madeAt, zone) + ' (' + esc(zone) + ') with murmur ' + esc(report.version), cls('muted'))
    + body.join('\n') + '\n</main></body></html>\n';
}
