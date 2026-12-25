/* The rows of Health that open in place. */
import { h, icon } from './dom.js';
import { state } from './state.js';
import { DATE_FULL, SESSION_SAYS, fmtN, isLive, momentOf, nameOf, timeEl } from './format.js';
import { api } from './api.js';
import { session, thread } from './links.js';
import { avatar } from './people.js';
import { bodyBlock } from './body.js';
import { muted } from './rows.js';
import { opening } from './unfold.js';

const who = (handle) => (handle === state.owner ? 'you' : nameOf(handle));
const named = (list) => (list.length ? list.map((d) => who(d.recipient)).join(', ') : 'nobody yet');
/** The question in full, how far it got, and the ways on. */
function question(w, key) {
  const node = h('div', { class: 'hl-more' }, muted('Loading'));
  const ways = h('div', { class: 'hl-ways' },
    h('a', { class: 'btn btn-outline btn-s', href: thread(w.threadId, w.messageId), 'data-k': key + ':chat', tip: 'Read the whole thread',
      text: 'Open in chat' }),
    w.on.filter((x) => x !== state.owner).map((x) => h('a', { class: 'lk', href: session(x), 'data-k': key + ':' + x, tip: SESSION_SAYS, text: nameOf(x) })));
  api('/api/thread?threadId=' + w.threadId + '&messageId=' + w.messageId + '&full=1').then((res) => {
    const msg = res.messages.find((m) => m.id === w.messageId);
    if (!msg) throw new Error('This message is gone.');
    const sent = msg.deliveries || [];
    const at = (...states) => named(sent.filter((d) => states.includes(d.state)));
    node.replaceChildren(bodyBlock(String(msg.body || '')), h('dl', { class: 'kv' },
      h('dt', { text: 'Got it' }), h('dd', { text: at('delivered', 'acknowledged', 'replied') }),
      h('dt', { text: 'Read it' }), h('dd', { text: at('acknowledged', 'replied') }),
      h('dt', { text: 'Answered' }), h('dd', { text: at('replied') })), ways);
  }).catch((e) => node.replaceChildren(h('p', { class: 'muted', text: e.message }), ways));
  return node;
}
export function waitRow(w) {
  const subject = (w.subject || '(no subject)') + (w.paused ? ', paused until answered' : '');
  const line = (w.from === state.owner ? 'You wait for ' : nameOf(w.from) + ' waits for ') + w.on.map(who).join(', ');
  const key = 'w:' + w.messageId + ':' + w.from;
  const toggle = h('button', { type: 'button', class: 'att-t', 'data-k': key, tip: 'Show the question and who has answered' },
    h('b', { text: line }), h('small', { text: subject }));
  const head = h('div', { class: 'att' }, avatar(w.from), toggle,
    h('span', { class: 'muted' }, timeEl(w.since, 'num')),
    h('a', { class: 'btn btn-outline btn-s', href: thread(w.threadId, w.messageId), 'data-k': 'o:' + w.messageId,
      'aria-label': 'Open: ' + subject, tip: 'Read it in its thread' }, 'Open'));
  return opening(key, head, toggle, () => question(w, 'wd:' + w.messageId + ':' + w.from), ' ' + w.on);
}

const REASONS = {
  owner_starts: () => 'Only you start threads in this group',
  duplicate: () => 'Same message sent twice within a minute',
  rate_limited: () => 'More than 20 messages in a minute',
  // Only who was full is named: an older broker says only whom it was for, which is enough when that is one.
  cap_inbox: ({ to, full }) => {
    const names = full?.length ? full : to.length === 1 ? to : null;
    return (names ? names.map(nameOf).join(', ') : 'A recipient') + ' had 200 messages waiting';
  },
};
const HELP = {
  owner_starts: 'It can write in an open thread of the group. To let it start one, open the group\u2019s Settings.',
  duplicate: 'The first one went through. To say it again, wait a minute or change the words.',
  rate_limited: 'Wait a minute, then send again. One message to several sessions counts once.',
  cap_inbox: 'Let the full session take its messages in, or clear them on its page, then send again.',
};
export function refusedRow(r) {
  const line = nameOf(r.from) + ' to ' + r.to.map(nameOf).join(', ');
  const why = REASONS[r.code] ? REASONS[r.code](r) : r.code;
  const key = 'r:' + r.at + ':' + r.from + ':' + r.code;
  const head = h('button', { type: 'button', class: 'att', 'data-k': key, tip: 'Show why and what to do' }, avatar(r.from),
    h('span', { class: 'att-t' }, h('b', { text: line }), h('small', { text: why })),
    h('span', { class: 'muted num', tip: 'Refused ' + DATE_FULL.format(r.at), text: momentOf(r.at) }), icon('down', 'xs'));
  return opening(key, head, head, () => h('div', { class: 'hl-more' },
    h('p', { text: 'Refused ' + momentOf(r.at) + ', and nothing of it was delivered. ' + why + '.' }),
    HELP[r.code] ? h('p', { text: HELP[r.code] }) : null));
}

/** A session with messages on their way, and what they wait for. */
export function queuedRow({ handle, messages }) {
  const p = state.peerMap.get(handle);
  const because = p && isLive(p) ? 'Live: they arrive at its next step'
    : 'Offline: they arrive when the session comes back';
  return h('a', { class: 'att', href: session(handle), tip: SESSION_SAYS, 'data-k': 'q:' + handle }, avatar(handle, '', p?.presence),
    h('span', { class: 'att-t' }, h('b', { text: nameOf(handle) }), h('small', { text: because })),
    h('span', { class: 'muted num', tip: 'Messages still on their way to it', text: fmtN(messages) + ' waiting' }));
}
