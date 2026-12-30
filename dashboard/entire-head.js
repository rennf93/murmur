/* What every tab of the Entire page has: the tabs, how old the answer is, Refresh, and why nothing new came. */
import { h } from './dom.js';
import { ENTIRE, troubleSays } from './entire-reviews.js';
import { ago, rel } from './format.js';
import { restartNote } from './rows.js';

export const outLink = (to, text, tip) => h('a', { class: 'lk', href: to, tip, target: '_blank', rel: 'noopener noreferrer' }, text);

/** Why the last try brought nothing new, above what was there before. */
export function banner(asked) {
  if (!asked?.trouble) return null;
  const says = troubleSays(asked.trouble, asked.value ? ago(asked.at) : '');
  if (says.command) return h('div', { class: 'en-trouble' }, restartNote(says.text, says.command));
  const more = says.link ? outLink(ENTIRE, says.link, 'Opens entire.com in a new tab') : null;
  return h('p', { class: 'en-trouble note-l', role: 'status' }, says.text + ' ', more);
}

/** `tabs` as pages/entire.js has them; `go` keeps a press on the open tab in this document. */
export const tabLinks = (tabs, open, counts, go) => tabs.map((t, i) => h('a', { role: 'tab', href: t.to(), 'aria-selected': String(t.id === open),
  'data-k': 'tab:' + t.id, tip: t.tip, onclick: go && t.id === open ? (e) => go(e, t.to()) : null }, t.label,
  counts[i] ? h('span', { class: 'num', tip: 'Reviews that need you', text: ' ' + counts[i] }) : null));

export function askedSays(asked, failed) {
  if (asked?.asking) return 'Asking Entire';
  if (!asked?.at) return asked?.trouble || failed ? '' : 'Not asked yet';
  const age = rel(asked.at, true);
  return 'Asked ' + (age === '0s' ? 'just now' : age + ' ago');
}

export function headOf(again) {
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Entire' });
  const asked = h('span', { class: 'muted num', role: 'status', tip: 'When Entire last answered' });
  const refresh = h('button', { type: 'button', class: 'btn btn-outline btn-s', tip: 'Ask Entire again', onclick: again }, 'Refresh');
  const node = h('div', { class: 'en-head' }, tabs, h('span', { class: 'spacer' }), h('div', { class: 'en-when' }, asked, refresh));
  return { node, tabs, asked };
}
