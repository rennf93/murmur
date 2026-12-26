/* The Assistant section of Settings. Its parts share one object, as: the card, what the server last said (v), what is typed and
   not saved, the provider being chosen (pick), the models once asked for, the last trial and the page's kit. */
import { h } from './dom.js';
import { api } from './api.js';
import { DATE_SHORT, TIME, companyOf, fmtN, now, openToAll } from './format.js';
// How many changes stand open before the rest is asked for.
const FIRST = 5;
import { thread } from './links.js';
import { toast } from './windows.js';

const ELSEWHERE = 'Change these on the computer that runs murmur.';
const DOES = 'Gives new threads a short title, and a team or a theme. ';
const PROVIDERS = [['claude', 'Claude'], ['codex', 'Codex'], ['hummin', 'Hummin'], ['local', 'Local']];
/** Who gets the parts of messages the assistant reads. */
function goes(setup) {
  const company = companyOf(setup);
  return company ? 'Parts of your messages go to ' + company + '.' : 'Local: nothing leaves your network.';
}
const at = (ms) => TIME.format(ms) + (DATE_SHORT.format(ms) === DATE_SHORT.format(now()) ? '' : ' on ' + DATE_SHORT.format(ms));
const post = (path, body) => api('/api/assistant' + path, { method: 'POST', body });

/* Drops the list of models, and the answer to one still asked for. */
function forget(as) {
  as.models = null;
  as.asking = null;
}
/* k: the field it saves, if one. */
async function change(as, body, k) {
  try {
    as.v = await post('', body);
    as.typed.delete(k);
    if (body.provider !== undefined) as.pick = null;
    // The list and the trial were another setup's.
    if (body.provider !== undefined || body.address !== undefined || body.key !== undefined) forget(as);
    if (body.provider !== undefined || body.model !== undefined || body.key !== undefined) as.tried = null;
  } catch (e) { toast(e.message, 'err'); }
  paint(as);
}
/* What a model is asked of: the provider being chosen, else the one in use. */
const chosen = (as) => as.pick || as.v;
const keyFor = ({ key }) => (key === undefined ? {} : { key });
/* One request holds a new provider with its model, address and key, so no setup ever pairs one with another's model. */
function take(as, model) {
  const { pick } = as;
  change(as, pick ? { provider: pick.provider, model, ...(pick.address ? { address: pick.address } : {}), ...keyFor(pick) } : { model }, 'model');
}
function choose(as, provider) {
  as.pick = provider === as.v.provider ? null : { provider, address: as.v.address };
  forget(as);
  for (const k of ['model', 'find', 'key']) as.typed.delete(k);
  if (as.pick && (provider !== 'local' || as.v.address)) browse(as);
  else paint(as);
}
/* A field and its Save button; Enter saves too. empty: it can be saved with nothing in it. */
function field(as, k, label, value, more, save, empty = false) {
  const input = h('input', { type: 'text', 'data-k': k, 'aria-label': label, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...more });
  input.value = as.typed.get(k) ?? value;
  input.addEventListener('input', () => as.typed.set(k, input.value));
  const typed = () => { if (empty || input.value.trim()) save(input.value.trim()); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); typed(); } });
  const what = label.toLowerCase();
  return [h('div', { class: 'field' }, input), as.kit.btn('save-' + k, 'Save', 'Save the ' + what, typed, 'btn-outline', 'Save ' + what)];
}
/* The provider's own list, asked for only on a press. The box narrows it without a repaint, which would take the focus. */
function modelList(as) {
  const list = h('div', { class: 'set-ctl set-models', role: 'group', 'aria-label': 'Models' });
  const fill = () => {
    const q = (as.typed.get('find') || '').trim().toLowerCase();
    const found = as.models.models.filter((m) => m.toLowerCase().includes(q));
    list.replaceChildren(...found.map((m) => as.kit.btn('model:' + m, m, 'Use this model', () => take(as, m),
      !as.pick && m === as.v.model ? 'btn-primary' : 'btn-outline')));
    if (!found.length) list.append(h('span', { class: 'set-d', text: 'No model matches.' }));
  };
  const input = h('input', { type: 'text', 'data-k': 'find', 'aria-label': 'Search models', placeholder: 'Search models',
    autocomplete: 'off', spellcheck: 'false' });
  input.value = as.typed.get('find') || '';
  input.addEventListener('input', () => { as.typed.set('find', input.value); fill(); });
  fill();
  // A short list is read at a glance.
  return [as.models.models.length > 8 ? h('div', { class: 'field set-more' }, input) : null, list];
}
async function browse(as) {
  const asked = chosen(as);
  const { provider, address } = asked;
  const mine = {};
  as.asking = mine;
  try {
    const got = await post('/models', { provider, ...(provider === 'local' && address ? { address, ...keyFor(asked) } : {}) });
    // Another provider, address or key was given meanwhile: this list is not its.
    if (as.asking !== mine) return;
    as.models = got;
  } catch (e) { toast(e.message, 'err'); }
  paint(as);
}
/* The server being chosen got this field: its old list goes at once, and it is asked again. */
function again(as, k) {
  as.typed.delete(k);
  forget(as);
  paint(as);
  browse(as);
}
function modelRow(as) {
  const { v, kit, models, pick } = as;
  if (pick && pick.provider === 'local' && !pick.address) return null;
  return kit.row('Model', models?.reason ? 'No list: ' + models.reason + '. Type the exact name.' : null, h('div', { class: 'set-ctl' },
    field(as, 'model', 'Model', pick ? '' : v.model, {}, (model) => take(as, model)),
    kit.btn('browse', 'Show models', 'Ask the provider which models it has', () => browse(as), 'btn-ghost'),
    models?.models ? modelList(as) : null), true);
}
async function tryIt(as) {
  as.tried = 'asking';
  paint(as);
  try { as.tried = await post('/try', {}); } catch (e) { as.tried = null; toast(e.message, 'err'); }
  paint(as);
}
const placed = (t) => (t.team ? '@' + t.team : t.theme || 'no team');
function triedRows({ tried, kit }) {
  if (!tried || tried === 'asking') return [];
  if (!tried.ok) return [h('p', { class: 'set-note', role: 'status', text: 'It did not work: ' + tried.reason + '.' })];
  return [...tried.threads.map((t) => kit.row(t.title, 't' + t.threadId + ', ' + placed(t), null)),
    h('p', { class: 'set-note', role: 'status', text: fmtN(tried.tokens) + ' tokens in ' + fmtN(tried.ms) + ' ms. Nothing was changed.' })];
}
async function undo(as, id) {
  try {
    const got = await post('/undo', { change: id });
    toast(got.undone ? 'Taken back' : 'Nothing to take back');
  } catch (e) { toast(e.message, 'err'); }
  await refresh(as);
}
function changeRow(as, c) {
  const said = ['t' + c.threadId, at(c.at), c.titleWas ? 'was "' + c.titleWas + '"' : null,
    c.groupNow ? 'filed under @' + c.groupNow : null].filter(Boolean).join(', ');
  const open = h('a', { class: 'btn btn-ghost btn-s', href: thread(c.threadId), 'data-k': 'open:' + c.id, tip: 'Open that thread', text: 'Open' });
  return as.kit.row(c.title, said, h('div', { class: 'set-ctl' }, open, c.undoneAt === null
    ? as.kit.btn('undo:' + c.id, 'Undo', 'Take back this change and the later ones of its thread', () => undo(as, c.id), 'btn-outline', 'Undo ' + c.title)
    : h('span', { class: 'set-d', text: 'Undone' })));
}
/* The newest changes, and the rest on a press. */
function changeRows(as) {
  const all = as.v.changes || [];
  if (!all.length) return [];
  const head = h('h3', { class: 'set-note', text: 'Newest changes' });
  if (as.all || all.length <= FIRST) return [head, ...all.map((c) => changeRow(as, c))];
  const more = as.kit.btn('all', 'Show all ' + fmtN(all.length), 'List the rest here', () => {
    as.all = true;
    paint(as);
    // The button went: the focus goes to the first change it brought.
    as.card.querySelector('[data-k="open:' + all[FIRST].id + '"]')?.focus();
  }, 'btn-ghost');
  return [head, ...all.slice(0, FIRST).map((c) => changeRow(as, c)), h('div', { class: 'set-row end' }, more)];
}
/* A pause or failure, in the provider's own words. */
function trouble({ v }) {
  return [
    v.old ? 'Restart the broker: it is older than this dashboard.' : null,
    v.reason ? 'Off: ' + v.reason + '.' : null,
    v.error ? 'Last error, ' + at(v.error.at) + ', ' + v.error.model + ': ' + v.error.message : null,
    v.pausedUntil ? 'Paused until ' + at(v.pausedUntil) + '.' : null,
  ].filter(Boolean).map((text) => h('p', { class: 'set-note', role: 'status', text }));
}
/* Until a model is chosen the old setup stays: said with the way back. */
function pending(as) {
  const { pick, v, kit } = as;
  if (!pick) return null;
  const name = PROVIDERS.find(([id]) => id === pick.provider)[1];
  return kit.row('Not saved yet', 'Choose a model to change to ' + name + '. ' + goes({ ...pick, model: '' }) + ' Until then ' + v.model + ' stays in use.',
    kit.btn('keep', 'Keep ' + v.model, 'Leave the setup as it is', () => choose(as, v.provider), 'btn-outline'));
}
function addressRow(as) {
  const { pick, v, kit } = as;
  if (chosen(as).provider !== 'local') return null;
  const save = pick ? (address) => {
    if (address !== pick.address) delete pick.key;
    pick.address = address;
    again(as, 'address');
  } : (address) => change(as, { address }, 'address');
  return kit.row('Address', 'The server that speaks for the model, on this computer or your network.', h('div', { class: 'set-ctl' },
    field(as, 'address', 'Address', chosen(as).address || '', { placeholder: 'Starts with http, then a host and a port' }, save)), true);
}
/* Whether the server being chosen gets a key: the one typed for it, else the stored one, at its own address. */
function hasKey({ pick, v }) {
  if (!pick) return v.hasKey;
  return pick.key === undefined ? v.hasKey && pick.address === v.address : pick.key !== null;
}
function keyRow(as) {
  const { pick, kit } = as;
  const { provider, address } = chosen(as);
  if (provider !== 'local' || !address) return null;
  const has = hasKey(as);
  const save = (typed) => {
    const key = typed || null;
    if (!pick) { change(as, { key }, 'key'); return; }
    pick.key = key;
    again(as, 'key');
  };
  const says = ['Only for a server that asks for one.', has ? 'Save it empty to remove it.' : null,
    has && openToAll(address) ? 'The key travels unencrypted.' : null].filter(Boolean).join(' ');
  return kit.row('Key', says, h('div', { class: 'set-ctl' },
    field(as, 'key', 'Key', '', { type: 'password', placeholder: has ? 'set' : '' }, save, true)), true);
}
/* A local model has no limit. The stored one is kept for the next that costs tokens. */
function limitRow({ v, kit }, says, control, wide) {
  if (v.local) return kit.row('Daily limit', 'None. A local model costs no tokens at a provider.', null);
  return kit.row('Daily limit', v.used === undefined ? says : fmtN(v.used) + ' of ' + fmtN(v.limit) + ' tokens used today.', control, wide);
}
/* On another device: what is set, and nothing to press. */
function readOnly(as) {
  const { v, kit } = as;
  return [kit.row('Assistant', ELSEWHERE, h('span', { class: 'muted', text: v.on ? 'On' : 'Off' })),
    kit.row('Model', goes(v), h('span', { class: 'muted', text: v.model })),
    v.provider === 'local' ? kit.row('Key', null, h('span', { class: 'muted', text: v.hasKey ? 'Set' : 'None' })) : null,
    limitRow(as, null, h('span', { class: 'muted', text: fmtN(v.limit) + ' tokens' }))];
}
function setUp(as) {
  const { v, kit } = as;
  const sw = kit.switchEl('Assistant', v.on, 'Off: nothing is read and no model is asked', (on) => change(as, { on }));
  sw.dataset.k = 'assistant';
  const pills = h('div', { class: 'set-ctl', role: 'group', 'aria-label': 'Provider' }, PROVIDERS.map(([id, label]) => {
    const on = chosen(as).provider === id;
    const b = kit.btn('provider:' + id, label, 'Ask through ' + label, () => choose(as, id), on ? 'btn-primary' : 'btn-outline');
    b.setAttribute('aria-pressed', String(on));
    return b;
  }));
  const trial = kit.btn('try', as.tried === 'asking' ? 'Asking...' : 'Try it', 'Name up to three recent threads, and change nothing',
    () => { if (as.tried !== 'asking') tryIt(as); }, 'btn-outline');
  return [
    kit.row('Assistant', DOES + goes(v), sw),
    kit.row('Provider', null, pills),
    pending(as),
    addressRow(as),
    keyRow(as),
    modelRow(as),
    limitRow(as, 'Tokens a day.', h('div', { class: 'set-ctl' },
      field(as, 'limit', 'Daily limit', String(v.limit), { inputmode: 'numeric' }, (text) => change(as, { limit: Number(text) }, 'limit'))), true),
    kit.row('Try it', 'Shows what it would do.', trial),
    ...triedRows(as),
  ];
}
function paint(as) {
  const { v, card, kit } = as;
  as.drawn = JSON.stringify(v);
  const had = card.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  if (v.remote) {
    card.replaceChildren(kit.row('Assistant', 'Set it on the computer that runs murmur.', null));
    return;
  }
  card.replaceChildren(...[...(v.here ? setUp(as) : readOnly(as)), ...trouble(as), ...changeRows(as)].filter(Boolean));
  if (had) card.querySelector('[data-k="' + had + '"]')?.focus({ preventScroll: true });
}
async function refresh(as) {
  let v;
  try { v = await api('/api/assistant'); } catch (e) {
    if (!as.v) as.card.replaceChildren(as.kit.row('Not available', e.message, null));
    return;
  }
  // A repaint would drop what is being typed; an unchanged answer is not worth one.
  const typing = as.card.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
  if (typing || JSON.stringify(v) === as.drawn) return;
  as.v = v;
  paint(as);
}
export function assistantSection(kit) {
  const sec = kit.section('Assistant');
  const as = { card: sec.lastChild, kit, v: null, drawn: '', pick: null, models: null, asking: null, tried: null, all: false, typed: new Map() };
  return { sec, refresh: () => refresh(as) };
}
