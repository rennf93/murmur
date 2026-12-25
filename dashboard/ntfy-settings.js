/* The Phone (ntfy) section of Settings. Its parts share one object, ph: the card, what the server last said (v), the group names,
   what is typed and not saved, by field, and the page's kit. */
import { h } from './dom.js';
import { api } from './api.js';
import { DATE_SHORT, TIME, now } from './format.js';
import { copyBtn, toast } from './windows.js';

const OFF = 'Tells your phone through ntfy when a session waits for your answer.';
const nameOfGroup = (group) => (group === null ? 'Threads without a group' : '@' + group);
const urlOf = (server) => { try { return new URL(server); } catch (_) { return {}; } };
const openToAll = (v) => v.hasToken && urlOf(v.server).protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(urlOf(v.server).hostname);

async function groupsFor(v) {
  if (!v.on || !v.here) return [];
  // The broker is away: the groups the setup knows.
  try { return (await api('/api/groups')).map((g) => g.name); } catch (_) { return Object.keys(v.topics).filter(Boolean); }
}

/* k: the field it saves, if one. */
async function change(ph, body, k) {
  try {
    ph.v = await api('/api/ntfy', { method: 'POST', body });
    ph.groups = await groupsFor(ph.v);
    ph.typed.delete(k);
    if (ph.editing === k) ph.editing = null;
  } catch (e) { toast(e.message, 'err'); }
  paint(ph);
}
async function sendTest(group) {
  try {
    const got = await api('/api/ntfy/test', { method: 'POST', body: { group } });
    toast(got.sent ? 'Test sent' : 'Not sent: ' + got.reason, got.sent ? null : 'err');
  } catch (e) { toast(e.message, 'err'); }
}

/* A field and its Save button; Enter saves too, Escape closes a topic's. */
function field(ph, k, label, value, more, save) {
  const input = h('input', { type: 'text', 'data-k': k, 'aria-label': label, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...more });
  input.value = ph.typed.get(k) ?? value;
  input.addEventListener('input', () => ph.typed.set(k, input.value));
  const typed = () => { if (input.value.trim()) change(ph, save(input.value.trim()), k); };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); typed(); }
    if (e.key === 'Escape' && ph.editing === k) { ph.typed.delete(k); ph.editing = null; paint(ph); }
  });
  const what = label.toLowerCase();
  return [h('div', { class: 'field' }, input), ph.kit.btn('save-' + k, 'Save', 'Save the ' + what, typed, 'btn-outline', 'Save ' + what)];
}
function serverRows(ph) {
  const { v, kit } = ph;
  const notes = [urlOf(v.server).hostname === 'ntfy.sh' ? 'On ntfy.sh, whoever knows a topic\'s name can read it.' : null,
    openToAll(v) ? 'The token travels unencrypted.' : null].filter(Boolean).join(' ');
  return [
    kit.row('Server', notes || null, h('div', { class: 'set-ctl' }, field(ph, 'server', 'Server', v.server, {}, (server) => ({ server }))), true),
    kit.row('Token', 'Only for a server that asks for one.', h('div', { class: 'set-ctl' },
      field(ph, 'token', 'Token', '', { type: 'password', placeholder: v.hasToken ? 'set' : '' }, (token) => ({ token })),
      v.hasToken ? kit.btn('token-remove', 'Remove', 'Send without a token', () => change(ph, { token: null }), 'btn-ghost', 'Remove the token') : null), true),
  ];
}
function topicControls(ph, group, name, topic) {
  const { kit } = ph;
  const key = name + ':topic';
  if (ph.editing === key) {
    return field(ph, key, 'Topic of ' + name, topic || '', { maxlength: '64' }, (next) => ({ group, topic: next }));
  }
  const edit = () => { ph.editing = key; paint(ph); ph.card.querySelector('[data-k="' + key + '"]')?.focus(); };
  return [topic ? h('code', { class: 'set-code', text: topic }) : h('span', { class: 'muted', text: 'No topic yet' }),
    topic ? copyBtn('topic of ' + name, topic) : null,
    kit.btn('change-' + key, 'Change', 'Type another topic', edit, 'btn-ghost', 'Change the topic of ' + name),
    topic ? kit.btn('test-' + key, 'Send a test', 'Sends a test message now', () => sendTest(group), 'btn-outline', 'Send a test to ' + name) : null];
}
function groupRow(ph, group) {
  const { kit, v } = ph;
  const name = nameOfGroup(group);
  const set = v.topics[group ?? ''] || { topic: null, on: false, headline: false };
  const sw = (k, label, on, tip, field_) => {
    const b = kit.switchEl(label, on, tip, (next) => change(ph, { group, [field_]: next }));
    b.dataset.k = name + ':' + k;
    return b;
  };
  const out = kit.row(name, null, sw('on', 'Phone notifications for ' + name, set.on, 'Off: nothing is sent for these threads', 'on'));
  out.append(h('div', { class: 'set-ctl set-more' }, topicControls(ph, group, name, set.topic)));
  out.append(h('div', { class: 'set-ctl set-more' },
    h('span', { class: 'set-d', text: 'Headline: the first line and this computer\'s name then go to the ntfy server.' }),
    sw('headline', 'Headline for ' + name, set.headline, 'Off: the message only says who asks', 'headline')));
  return out;
}
/* A pause or failure, each said once. */
function trouble({ v }) {
  const day = (ms) => DATE_SHORT.format(ms);
  const at = (ms) => TIME.format(ms) + (day(ms) === day(now()) ? '' : ' on ' + day(ms));
  const said = [
    v.old ? 'Restart the broker: it is older than this dashboard.' : null,
    v.reason ? 'Off: ' + v.reason + '.' : null,
    v.pausedUntil ? 'Paused until ' + at(v.pausedUntil) + ': too many messages (429).' : null,
    ...(v.failures || []).map((f) => nameOfGroup(f.group) + ': ' + f.reason + '. Next try at ' + at(f.until) + '.'),
  ].filter(Boolean);
  return [...new Set(said)].map((text) => h('p', { class: 'set-note', role: 'status', text }));
}
function paint(ph) {
  const { v, card, kit } = ph;
  ph.drawn = JSON.stringify([v, ph.groups]);
  const had = card.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  if (v.remote || v.here === false) {
    card.replaceChildren(kit.row('Phone notifications', 'Set it on the computer that runs murmur.', null));
    return;
  }
  const sw = kit.switchEl('Phone notifications', v.on, 'Off: nothing is sent to your phone', (on) => change(ph, { on }));
  sw.dataset.k = 'ntfy';
  card.replaceChildren(...[kit.row('Phone notifications', OFF, sw),
    ...(v.on ? [...serverRows(ph), ...ph.groups.map((g) => groupRow(ph, g)), groupRow(ph, null)] : []), ...trouble(ph)]);
  // A topic's field that closed leaves the focus on the button that opened it.
  const at = (k) => card.querySelector('[data-k="' + k + '"]');
  if (had) (at(had) || at('change-' + had.replace(/^save-/, '')))?.focus({ preventScroll: true });
}
async function refresh(ph) {
  let v;
  let groups;
  try {
    v = await api('/api/ntfy');
    groups = await groupsFor(v);
  } catch (e) {
    if (!ph.v) ph.card.replaceChildren(ph.kit.row('Not available', e.message, null));
    return;
  }
  // A repaint would drop what is being typed; an unchanged answer is not worth one.
  const typing = ph.card.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
  if (typing || JSON.stringify([v, groups]) === ph.drawn) return;
  ph.v = v;
  ph.groups = groups;
  paint(ph);
}
export function phoneSection(kit) {
  const sec = kit.section('Phone (ntfy)');
  const ph = { card: sec.lastChild, kit, v: null, groups: [], drawn: '', editing: null, typed: new Map() };
  return { sec, refresh: () => refresh(ph) };
}
