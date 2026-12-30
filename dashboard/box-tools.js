/* The toolbar of the message box: Kind, Delivery, References, the send key and Send. */
import { MOD, h, icon } from './dom.js';
import { prefs } from './prefs.js';
import { KINDS, KIND_SAYS } from './format.js';
import { openMenu, openPopover } from './windows.js';

export const isSendKey = (e) => e.key === 'Enter' && !e.isComposing && (e.metaKey || e.ctrlKey || (prefs.send === 'enter' && !e.shiftKey && !e.altKey));
export const sendHint = () => (prefs.send === 'enter' ? 'Enter' : MOD + ' Enter');
const MODE_HINT = { push: 'Wake them now', notify: 'They see it at their next turn', silent: 'Stored, no notice' };
const MODE_ICON = { push: 'bolt', notify: 'bell', silent: 'belloff' };
const MODE_LABEL = { push: 'Push', notify: 'Notify', silent: 'Silent' };
export const sendButton = () => h('button', { type: 'button', class: 'send-btn', disabled: true, tip: 'Deliver it to the recipients' }, icon('send', 's'),
  h('span', { text: 'Send' }));
/** Kind, Delivery, References, the send key and Send. */
export function makeToolbar(m, send, onClose) {
  const tool = (label, popup, onclick) => h('button', { type: 'button', class: 'tb', 'aria-label': label, 'aria-haspopup': popup, 'aria-expanded': 'false',
    onclick });
  const kindBtn = tool('Kind', 'menu', (e) => openMenu(e.currentTarget,
    [{ label: 'No kind', dot: 'none', checked: !m.c.kind, run: () => m.setKind(null) }].concat(
      KINDS.map((k) => ({ label: k, dot: k, checked: m.c.kind === k, run: () => m.setKind(k) }))), { label: 'Kind' }));
  const modeBtn = tool('Delivery', 'menu', (e) => openMenu(e.currentTarget,
    ['push', 'notify', 'silent'].map((v) => ({ label: MODE_LABEL[v], sub: MODE_HINT[v], icon: MODE_ICON[v], checked: m.effMode() === v,
      run: () => m.setMode(v) })), { label: 'Delivery' }));
  const refsBtn = tool('References', 'dialog', (e) => openPopover(e.currentTarget, [
    h('div', { class: 'field' }, h('label', { for: m.refs.id, text: 'References' }), m.refs,
      h('p', { class: 'hint-l', text: 'Paths or message ids, separated by commas or new lines.' })),
    m.replField,
  ], { label: 'References', onClose }));
  m.showRefs = () => { if (refsBtn.getAttribute('aria-expanded') !== 'true') refsBtn.click(); m.repl.focus(); };
  const hint = h('span', { class: 'dock-hint' }, h('kbd', { 'data-sendkbd': '1', text: sendHint() }), h('span', { text: 'to send' }));
  const paint = () => {
    const k = m.c.kind;
    kindBtn.replaceChildren(k ? h('i', { class: 'mdot k-' + k }) : icon('tag', 's'), h('span', { class: 'tb-l', text: k || 'Kind' }));
    kindBtn.classList.toggle('on', !!k);
    kindBtn.dataset.tip = k ? KIND_SAYS[k] : 'Say what kind of message this is';
    kindBtn.setAttribute('aria-label', 'Kind: ' + (k || 'none'));
    const ev = m.effMode();
    modeBtn.replaceChildren(...[icon(MODE_ICON[ev], 's'), m.c.mode ? h('span', { class: 'tb-l tb-ml', text: MODE_LABEL[ev] }) : null].filter(Boolean));
    modeBtn.classList.toggle('on', !!m.c.mode);
    modeBtn.setAttribute('aria-label', 'Delivery: ' + MODE_LABEL[ev] + '. ' + MODE_HINT[ev]);
    modeBtn.dataset.tip = MODE_LABEL[ev] + ': ' + MODE_HINT[ev];
    const nrefs = m.refs.value.split(/[,\n]+/).filter((x) => x.trim()).length + (!m.replField.hidden && m.repl.value.trim() ? 1 : 0);
    refsBtn.replaceChildren(...[icon('link', 's'), nrefs ? h('span', { class: 'tb-n num', text: String(nrefs) }) : null].filter(Boolean));
    refsBtn.classList.toggle('on', nrefs > 0);
    refsBtn.setAttribute('aria-label', 'References' + (nrefs ? ': ' + nrefs : ''));
    refsBtn.dataset.tip = 'Add file paths or message ids it is about';
  };
  const { button, input } = m.attach;
  return { el: h('div', { class: 'dock-bar' }, kindBtn, modeBtn, refsBtn, button, input, h('span', { class: 'spacer' }), hint, send), paint, modeBtn };
}
export function paintSendHints() {
  document.querySelectorAll('[data-sendkbd]').forEach((k) => { k.textContent = sendHint(); });
}
