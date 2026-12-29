/* One press answers a message: it counts down on its button and goes out. A second press sends it now, Undo takes it back,
   Add words opens the box with it. One at a time: an answer to another message sends the one before. */
import { h, icon, signedOut } from './dom.js';
import { redraw } from './state.js';
import { announce, toast } from './windows.js';
import { answered } from './store.js';
import { sendReply } from './box.js';
import { answersTo } from './answers.js';

const SECONDS = 5;
/** The one that counts down: { id, answer, left, timer }. */
let held = null;
/** On their way: message id to answer. */
const out = new Map();

// Answers are made anew for every drawing: what they send tells them apart.
const same = (a, b) => a?.body === b.body;
function release() {
  const was = held;
  held = null;
  clearInterval(was.timer);
  return was;
}
async function go() {
  const { id, answer } = release();
  if (signedOut()) return;
  out.set(id, answer);
  redraw('pressed', id);
  const arrived = await sendReply({ messageId: id, body: answer.body, verdict: answer.verdict });
  out.delete(id);
  if (arrived) { answered(id); toast('Answered and marked done'); }
  redraw('pressed', id);
}
function tick() {
  if (!--held.left) { go(); return; }
  document.querySelectorAll('.ans-left').forEach((n) => { n.textContent = String(held.left); });
}
function press(id, answer) {
  if (held?.id === id && same(held.answer, answer)) { go(); return; }
  // Another answer to the same message takes the place of the first.
  if (held?.id === id) release(); else if (held) go();
  held = { id, answer, left: SECONDS, timer: setInterval(tick, 1000) };
  announce(answer.label + ' is sent in ' + SECONDS + ' seconds. Undo takes it back.');
  redraw('pressed', id);
}
/** Stops the countdown on `id`, for whoever answers it another way. Returns what was pressed, or null. */
export function takeBack(id) {
  if (held?.id !== id) return null;
  const { answer } = release();
  redraw('pressed', id);
  return answer;
}
// The answer is kept until it is known to have arrived: the next page asks again.
window.addEventListener('pagehide', () => { if (held) go(); });

function answerButton(m, answer, i) {
  const going = held?.id === m.id && same(held.answer, answer);
  const label = answer.label + (going ? ', in ' : same(out.get(m.id), answer) ? ', sending' : '');
  const node = h('button', { type: 'button', 'data-k': 'ans' + i,
    // Not `disabled`: that would take the focus from the one that was pressed.
    'aria-disabled': out.has(m.id) ? 'true' : null,
    class: 'btn btn-outline btn-s ans-b' + (answer.verdict === 'agree' ? ' approve' : '') + (going ? ' going' : ''),
    'aria-label': answer.label + (going ? ': send now, m' : ', m') + m.id,
    tip: going ? 'Send it now' : 'Sends "' + answer.body + '" after ' + SECONDS + ' seconds',
    // The second click of a double-click would leave no time for Undo.
    onclick: (e) => { if (!(e.detail > 1) && !out.has(m.id)) press(m.id, answer); } }, label,
  going ? h('span', { class: 'ans-left num', text: String(held.left) }) : null, going ? ' s' : null);
  // Drawn anew in the middle, the bar goes on where it was.
  if (going) node.style.setProperty('--gone', (held.left - SECONDS) + 's');
  return node;
}
/** The buttons that answer `m` (id, kind, body), the pressed one in its place, and after them `rest`, or while one counts down Undo
    and Add words. words(): opens the box with it. */
export function answerButtons(m, words, rest) {
  const list = answersTo(m).map((answer, i) => answerButton(m, answer, i));
  if (out.has(m.id)) return list;
  if (held?.id !== m.id) return [...list, ...rest];
  return [...list,
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'undo', 'aria-label': 'Undo the answer to m' + m.id, tip: 'Nothing is sent',
      onclick: () => { takeBack(m.id); announce('Nothing was sent.'); } }, 'Undo'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'words', 'aria-label': 'Add words to the answer to m' + m.id,
      tip: 'Opens the box with the answer filled in', onclick: () => words() }, icon('reply', 's'), 'Add words')];
}
/** Draws `nodes` into `host`; the focus stays on the button it was on, or on the first. */
export function drawButtons(host, nodes) {
  const was = host.contains(document.activeElement) ? document.activeElement : null;
  host.replaceChildren(...nodes);
  if (was) (host.querySelector('[data-k="' + was.dataset.k + '"]') || nodes[0])?.focus({ preventScroll: true });
}
