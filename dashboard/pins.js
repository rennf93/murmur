/* What the owner pinned: whether a thread or a message is, and the controls that change it. */
import { h, icon } from './dom.js';
import { onRedraw, state } from './state.js';
import { toast } from './windows.js';
import { pinCall } from './store.js';

/** A broker from before pins knows none: nothing offers them then. */
export const canPin = () => state.pins !== null;
/** A pin stands on the whole chain of a thread and is listed with its newest part. */
export const threadPinned = (t) => canPin() && state.pins.some((p) => !p.message && p.threadId === (t.chainEnd || t.continuedBy || t.id));
export const messagePinned = (id) => canPin() && state.pins.some((p) => p.message?.id === id);
/** A thread of the list, as the open one names itself. */
export const listed = (id) => ({ ...state.index.get(id), id });
async function change(what, on) {
  try {
    await pinCall(what, on);
    toast(on ? 'Pinned on top of the thread list' : 'No longer pinned');
  } catch (e) { toast(e.message, 'err'); }
}
export const pinThread = (t) => change({ threadId: t.id }, !threadPinned(t));
export const pinMessage = (id) => change({ messageId: id }, !messagePinned(id));

/** One button for both states: pressed says it is pinned. */
export function paintPin(button, what, on) {
  button.setAttribute('aria-label', 'Pin ' + what);
  button.setAttribute('aria-pressed', String(on));
  button.dataset.tip = on ? 'Take it off the top of the thread list' : 'Keep it on top of the thread list';
}
const paint = (button) => {
  const id = Number(button.dataset.pins);
  button.hidden = !canPin();
  paintPin(button, 'message m' + id, messagePinned(id));
};
export function pinButton(m) {
  const button = h('button', { type: 'button', class: 'icon-btn sm pin-b', 'data-pins': m.id, onclick: () => pinMessage(m.id) }, icon('pin', 's'));
  paint(button);
  return button;
}
onRedraw('pins', () => document.querySelectorAll('.pin-b').forEach(paint));
