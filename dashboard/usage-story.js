/* Why murmur and not SendMessage, Claude Code's own tool: what the Usage page says about it. */
import { elsewhere, h } from './dom.js';
import { MEASURED_SAYS, SHORT, fmtN, now, plural, rel } from './format.js';
import { why } from './explain.js';
import { restartNote } from './rows.js';
import { tokens, usageSums } from './usage-sums.js';
import { ways } from './usage-ways.js';

/** Medians of docs/bench/consult.json, arms murmur and native-told; a test keeps them in step. */
export const BENCH = { murmurTokens: 362879, murmurCalls: 9, nativeTokens: 510931, nativeCalls: 13, date: 'Oct 20, 2026' };

export function leadLine(data, one) {
  const { fresh } = usageSums(data);
  if (!fresh) return null;
  const pct = (tokens(data.served.chars) / fresh) * 100;
  const share = pct < 0.1 ? 'less than 0.1%' : pct < 10 ? pct.toFixed(1) + '%' : fmtN(Math.round(pct)) + '%';
  return h('p', { class: 'u-lead' }, (one ? 'This session' : 'Your sessions') + ' used ' + SHORT.format(fresh) + ' new tokens. What '
    + (one ? 'it' : 'they') + ' read through murmur is ' + share + ' of that.');
}

/** What each way moves, in characters: what is read and what is written. */
export const moved = (o) => {
  const [murmur, sendMessage] = ways(o).map(([, , chars]) => chars);
  return { murmur, sendMessage };
};

function headline(v, rows) {
  if (!v.copies) return 'No messages between sessions in this time.';
  if (v.tools) {
    return 'SendMessage could not have made ' + fmtN(v.tools) + ' of these ' + plural(v.copies, 'delivery', 'deliveries')
      + ': one side was not Claude Code.';
  }
  if (v.copies > v.messages) return 'The same messages would have taken ' + fmtN(v.copies) + ' calls of SendMessage. murmur took ' + fmtN(v.messages) + '.';
  return rows.length ? 'SendMessage could have carried these messages, but not what is listed here.'
    : 'Nothing in this time that SendMessage could not have done.';
}

export const lasted = (ms) => (ms < 86400000 ? rel(now() - ms, true) : Math.floor(ms / 86400000) + 'd');

function rowsOf(v) {
  const words = (n, one, many) => (n === 1 ? one : many);
  const open = v.asked - v.answered;
  // What happened, the number that decides the row, its number shown, the rest of the murmur cell, SendMessage, what opens.
  return [
    ['To or from another tool', v.tools, v.tools, words(v.tools, ' delivery', ' deliveries'),
      'None: it only reaches Claude Code sessions', 'tools'],
    ['One message, several readers', v.copies > v.messages, v.messages, words(v.messages, ' message', ' messages') + ', each written once',
      fmtN(v.copies) + ' calls, one for each reader', 'copies'],
    ['News that needs no answer', v.quiet, v.quiet,
      words(v.quiet, ' one-line card, and no session was started for it', ' one-line cards, and no session was started for them'),
      'Each one starts a turn in an idle session', 'quiet'],
    ['The other session was away', v.waited, v.waited,
      words(v.waited, ' message', ' messages') + ' waited for it, the longest ' + lasted(v.longestMs), 'Only a running session can be reached', 'waited'],
    ['Questions', v.asked, v.answered, ' of ' + fmtN(v.asked) + ' answered' + (open ? ', the open ones stay listed' : ''),
      'No list of what is still open', 'asked'],
    ['Looking something up again', v.found, v.found, words(v.found, ' time', ' times') + ', from the shared threads',
      'Each session has only its own transcript', 'found'],
  ].filter((r) => r[1]);
}

/** A click anywhere on the row is one on its button; a link, a button and selected text are left alone. */
const openRow = (button) => (e) => {
  if (!e.target.closest('a, button') && !elsewhere(e) && !String(getSelection())) button.click();
};

function vsRows([what, , n, rest, other, name], open) {
  const [button, fold] = open(name, 'vs-open', h('span', { text: what }));
  return [h('tr', { class: 'vs-row', onclick: openRow(button) }, h('th', { scope: 'row' }, button),
    h('td', { 'data-l': 'murmur' }, h('span', null, h('b', { class: 'num', tip: 'Counted from your messages', text: fmtN(n) }), rest)),
    h('td', { 'data-l': 'SendMessage', class: 'muted', text: other })),
  h('tr', { class: 'vs-more' }, h('td', { colspan: '3' }, fold))];
}

function table(rows, open) {
  if (!rows.length) return null;
  return h('table', { class: 'tbl vs' },
    h('thead', null, h('tr', null, ['What happened', 'With murmur', 'With SendMessage'].map((text) => h('th', { scope: 'col', text })))),
    h('tbody', null, rows.map((row) => vsRows(row, open))));
}

function price(other) {
  if (!other) return null;
  const { murmur, sendMessage } = moved(other);
  if (murmur === sendMessage) return null;
  const [a, b] = [murmur, sendMessage].map((chars) => SHORT.format(tokens(chars)));
  return h('p', { class: 'vs-price muted', text: murmur > sendMessage
    ? 'The price: murmur moves more text, ' + a + ' tokens against ' + b + '. The panel below compares them.'
    : 'It also moves less text: ' + a + ' tokens against ' + b + '.' });
}

const bench = () => h('p', { class: 'vs-test muted' }, 'The same task done both ways, two sessions asked and both answers brought back: murmur used '
  + fmtN(BENCH.murmurTokens) + ' tokens and ' + BENCH.murmurCalls + ' model calls, SendMessage ' + fmtN(BENCH.nativeTokens) + ' and '
  + BENCH.nativeCalls + '. Medians of three runs with Claude Haiku on ' + BENCH.date + '. The docs show how, under Benchmarks.');

/** The panel; an older broker counts none of it. */
export function storyPanel({ versus, other }, open) {
  if (!versus) return restartNote();
  const title = 'murmur or SendMessage';
  const rows = rowsOf(versus);
  return h('section', { class: 'panel', 'aria-label': title },
    h('div', { class: 'panel-h' }, h('h2', { text: title, tabindex: '-1' }),
      why(title, 'SendMessage is Claude Code\'s own tool for writing to another session.',
        'The numbers are counted from your messages. The right side is what SendMessage does with the same messages, by its documentation. '
        + 'Choose a row to see what is behind it.'),
      h('span', { class: 'spacer' }), h('span', { class: 'badge ok', tip: MEASURED_SAYS, text: 'Measured' })),
    h('div', { class: 'panel-b' }, h('p', { class: 'vs-lead', text: headline(versus, rows) })),
    table(rows, open),
    h('div', { class: 'panel-b' }, price(other), bench()));
}
