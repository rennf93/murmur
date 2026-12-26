/* Settings: how the dashboard is reached, who you are, and how this browser looks and writes. */
import { MOD, h, icon, radioGroup } from '../dom.js';
import { lsSet, notifyOn, prefs, setNotify, themePref } from '../prefs.js';
import { redraw, state } from '../state.js';
import { DATE_SHORT, ago, now, peerOf } from '../format.js';
import { api, key } from '../api.js';
import { announce, confirmDialog, copyBtn, here, once, openKeys, toast } from '../windows.js';
import { setThemePref } from '../looks.js';
import { KEY, withKey } from '../keymap.js';
import { loadSettings, loadStatus, setOfflineOpen, setProfile } from '../store.js';
import { settings, visit } from '../links.js';
import { canNotify, clearNotices } from '../notices.js';
import { paintSendHints } from '../box-tools.js';
import { downloadBtn } from '../download.js';
import { forgetDrafts } from '../box.js';
import { lostKey } from '../signin.js';
import { phoneSection } from '../ntfy-settings.js';
import { assistantSection } from '../assistant-settings.js';
import { workSection } from '../work-settings.js';
import { entireSection } from '../entire-settings.js';
import { start } from '../frame.js';

const row = (title, desc, control, full) => h('div', { class: 'set-row' + (full ? ' full' : '') },
  h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: title }), desc ? h('span', { class: 'set-d', text: desc }) : null), control);
function switchEl(label, on, tip, onChange) {
  const b = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-checked': String(on), 'aria-label': label,
    tip }, h('i', { class: 'sw-k' }));
  b.addEventListener('click', () => { const v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(v)); onChange(v); });
  return b;
}
const slug = (name) => name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '');
const section = (name, ...rows) => h('section', { class: 'set-sec', id: 'set-' + slug(name), 'aria-label': name },
  h('h2', { text: name }),
  h('div', { class: 'set-card' }, rows));

const EXPORT_ALL = 'murmur export all';
const exportSection = () => section('Export', row('Export everything',
  'The command writes a folder with a page and a JSON file for each conversation, and the tables. The button saves all of it in one file.',
  h('div', { class: 'set-ctl' }, h('code', { class: 'set-code', text: EXPORT_ALL }), copyBtn('command', EXPORT_ALL),
    downloadBtn('everything', ['json'], (read, ctx) => read.everything(ctx), { text: 'Save as JSON', tip: 'Tables, charts and conversations' })), true));

/* Access: the address, sharing, start with the computer, signed-in browsers and codes.
   Its parts share one object, ac: the card, what the broker last said (a) and what is being done with it. */
const post = (path, body) => api(path, { method: 'POST', body });
const reload = async (ac) => { ac.a = await api('/api/access'); paintAccess(ac); };
const fail = (ac, e) => { toast(e.message, 'err'); paintAccess(ac); reload(ac).catch(() => {}); };
const btn = (k, text, tip, onclick, cls, label) => h('button', { type: 'button', class: 'btn btn-s ' + (cls || 'btn-outline'), 'data-k': k,
  'aria-label': label, tip, onclick, text });
const focusK = ({ card }, k) => {
  const n = card.querySelector('[data-k="' + k + '"]') || card.querySelector('[data-k]');
  if (n) n.focus({ preventScroll: true });
};
function addressRow(ac) {
  const { a } = ac;
  const out = row('Address', 'Bookmark this. It never changes.', h('div', { class: 'set-ctl' },
    h('code', { class: 'set-code', text: a.address }),
    copyBtn('address', a.address),
    a.here ? btn('change', 'Change', 'Set the name in the address', () => { ac.editing = !ac.editing; paintAccess(ac); if (ac.editing) focusK(ac, 'host'); },
      'btn-ghost') : null));
  if (ac.moved) out.append(h('p', { class: 'set-d set-more', text: 'Open it and sign in there once. This one keeps working.' }));
  if (ac.editing && a.here) out.append(hostForm(ac));
  return out;
}
function hostForm(ac) {
  const input = h('input', { type: 'text', 'data-k': 'host', 'aria-label': 'Computer name', 'aria-describedby': 'st-host-err', maxlength: '253',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  input.value = ac.a.host;
  const err = h('p', { class: 'err', id: 'st-host-err', role: 'alert' });
  const save = once(async (host) => {
    const old = ac.a.address;
    try { ac.a = await post('/api/access', { host }); } catch (e) {
      if (!here(input)) { toast('Could not change the address: ' + e.message, 'err'); return; }
      err.textContent = e.message; input.setAttribute('aria-invalid', 'true'); input.focus(); return;
    }
    ac.editing = false;
    ac.moved = ac.a.address !== old;
    paintAccess(ac); focusK(ac, 'change');
    if (ac.moved) announce('The address is now ' + ac.a.address + '. Open it and sign in there once. This one keeps working.');
  });
  const typed = () => { if (input.value.trim()) save(input.value.trim()); };
  input.addEventListener('input', () => { err.textContent = ''; input.removeAttribute('aria-invalid'); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); typed(); } });
  return h('div', { class: 'field set-more' }, input, err, h('div', { class: 'set-ctl' }, btn('save', 'Save', 'Use this name in the address', typed,
    'btn-outline', 'Save name'),
    btn('default', 'Use the default', 'Go back to the usual name', () => save(null), 'btn-ghost')));
}
function toggle(ac, name, label, on, tip) {
  if (!ac.a.here) return h('span', { class: 'muted', text: on ? 'On' : 'Off' });
  const sw = switchEl(label, on, tip, (v) => post('/api/access', { [name]: v }).then((next) => { ac.a = next; paintAccess(ac); }).catch((e) => fail(ac, e)));
  sw.dataset.k = name;
  return sw;
}
async function signOut(ac, b) {
  const used = key;
  if (b.you && !(await confirmDialog({ title: 'Sign out this browser?', text: 'You need a new code to sign in here again.',
    confirmLabel: 'Sign out' }))) return;
  try { await post('/api/access/signout', { id: b.id }); } catch (e) { if (e.status !== 404) { fail(ac, e); return; } }
  if (b.you) { forgetDrafts(); lostKey(used); return; }
  toast('Signed out ' + b.name);
  reload(ac).catch((e) => fail(ac, e));
}
const browserRow = (ac, b) => row(b.name, (b.you ? 'This browser, signed in ' : 'Signed in ') + DATE_SHORT.format(b.createdAt)
  + (b.you ? '' : ', last used ' + ago(b.usedAt)),
  h('div', { class: 'set-ctl' }, b.you ? h('span', { class: 'muted', text: 'now' }) : null,
    ac.a.here || b.you ? btn('out:' + b.id, 'Sign out', 'This browser then needs a new code', () => signOut(ac, b), 'btn-ghost',
      'Sign out ' + b.name) : null));
function deviceRow(ac) {
  const { a } = ac;
  const out = row('Add a device', 'Open the address there and enter a code.', a.here ? btn('code', 'Show a code', 'For signing in on another device',
    async () => {
    try { ac.code = await post('/api/access/code', {}); } catch (e) { fail(ac, e); return; }
    paintAccess(ac);
    announce('Code ' + ac.code.code.split('').join(' ') + '. Works once, for 10 minutes');
  }) : null);
  const { code } = ac;
  if (code && code.expiresAt > now()) out.append(h('div', { class: 'set-more' }, h('p', { class: 'code', text: code.code }),
    h('p', { class: 'set-d', text: 'Works once, for 10 minutes' })));
  if (!a.sharing) out.append(h('p', { class: 'set-d set-more', text: 'Turn on sharing so other devices can reach this computer.' }));
  return out;
}
function paintAccess(ac) {
  const { a, card } = ac;
  ac.drawn = JSON.stringify(a);
  const had = card.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  card.replaceChildren(...[
    addressRow(ac),
    row('Share on the local network',
      'Other devices can open this address and sign in with a code. Traffic is not encrypted, so use it on a network you trust.',
      toggle(ac, 'sharing', 'Share on the local network', a.sharing, 'Off: only this computer can open the dashboard')),
    a.atLogin == null ? null : row('Start with the computer', 'Keeps this page available after a restart. Takes effect at your next login.',
      toggle(ac, 'atLogin', 'Start with the computer', a.atLogin, 'Off: you start it yourself, with murmur dashboard')),
    ...a.browsers.slice().sort((x, y) => y.you - x.you).map((b) => browserRow(ac, b)),
    deviceRow(ac),
    a.here ? null : h('p', { class: 'set-note', text: 'Change these on the computer that runs murmur.' }),
  ].filter(Boolean));
  if (had) focusK(ac, had);
}
async function refreshAccess(ac) {
  let next;
  try { next = await api('/api/access'); } catch (e) { if (!ac.a) ac.card.replaceChildren(row('Not available', e.message, null)); return; }
  // A repaint would drop the name being typed; an unchanged answer is not worth one.
  if (ac.editing || JSON.stringify(next) === ac.drawn) return;
  ac.a = next;
  paintAccess(ac);
}
function accessSection() {
  const sec = section('Access');
  const ac = { card: sec.lastChild, a: null, drawn: '', editing: false, moved: false, code: null };
  return { sec, refresh: () => refreshAccess(ac) };
}

/* Browsers give notifications to secure addresses only: localhost is one, the dashboard's own name over http is not. */
// This server under its other name, so built from the page's own protocol and port.
const local = () => location.protocol + '//localhost:' + location.port;
async function openLocal() {
  try {
    const { code } = await post('/api/access/code', {});
    visit(local() + settings() + '#code=' + code);
  } catch (e) { toast(e.message, 'err'); }
}
function notifySwitch(permission, switched) {
  const sw = switchEl('Desktop notifications', notifyOn() && permission === 'granted', 'Off: this browser says nothing', async (on) => {
    const answer = on ? await window.Notification.requestPermission() : null;
    if (!on) clearNotices();
    setNotify(on && answer === 'granted');
    sw.setAttribute('aria-checked', String(notifyOn()));
    switched();
    if (answer === 'granted' && !notifyOn()) toast('This browser keeps no settings, so notifications stay off.', 'err');
  });
  return sw;
}
function notifyRow(here, switched) {
  const say = (text, control) => row('Desktop notifications', text, control || null);
  if (!window.isSecureContext) {
    if (!here) return say('Notifications work only on the computer that runs murmur.');
    return say('Browsers allow notifications only at ' + local() + '.',
      btn('local', 'Open there', 'Opens this page at localhost, signed in', openLocal));
  }
  if (!canNotify()) return say('This browser cannot show notifications.');
  const { permission } = window.Notification;
  if (permission === 'denied') return say('This browser blocks them. Allow notifications for this address in its site settings.');
  return say('Tells you when a session waits for your answer. A dashboard tab must be open, and this computer must allow the browser to notify.', notifySwitch(permission, switched));
}
function notifySection() {
  const sec = section('Notifications');
  let drawn = '';
  async function refresh() {
    let here = false;
    if (!window.isSecureContext) {
      try { ({ here } = await api('/api/access')); } catch (_) { return; }
    }
    // An unchanged row is left alone: a repaint would take the focus.
    const permission = window.Notification?.permission;
    const now = () => [here, permission, notifyOn()].join(' ');
    if (now() === drawn) return;
    drawn = now();
    sec.lastChild.replaceChildren(notifyRow(here, () => { drawn = now(); }));
  }
  return { sec, refresh };
}

/* The profile form's fields and what the broker holds (st) share one object, pf. */
const dirty = ({ save, dispIn, roleIn, handleIn, st }) => {
  save.disabled = dispIn.value.trim() === (st.display || '') && roleIn.value.trim() === (st.role || '') && handleIn.value.trim() === (st.handle || '');
};
function refuse(input, err, text) { err.textContent = text; input.setAttribute('aria-invalid', 'true'); input.focus(); }
function saver(pf) {
  return once(async () => {
    if (pf.save.disabled) return;
    const { dispIn, roleIn, handleIn, dErr, rErr, hErr } = pf;
    const d = dispIn.value.trim();
    const r = roleIn.value.trim();
    const name = handleIn.value.trim();
    for (const [input, err] of [[dispIn, dErr], [roleIn, rErr], [handleIn, hErr]]) { err.textContent = ''; input.removeAttribute('aria-invalid'); }
    // A new home has no display name, so an empty one is refused only where it would remove one.
    if (!d && pf.st.display) { refuse(dispIn, dErr, 'Enter the name other agents should see.'); return; }
    if (d.length > 60) { refuse(dispIn, dErr, 'Keep the name to 60 characters or fewer.'); return; }
    if (r.length > 60) { refuse(roleIn, rErr, 'Keep the role to 60 characters or fewer.'); return; }
    pf.save.disabled = true;
    pf.saving = true;
    const body = {};
    if (d !== (pf.st.display || '')) body.display = d;
    if (r !== (pf.st.role || '')) body.role = r;
    let at = [dispIn, dErr];
    try {
      if (name !== pf.st.handle) {
        at = [handleIn, hErr];
        await api('/api/peer', { method: 'POST', body: { action: 'rename', handle: pf.st.handle, to: name } });
        pf.st = Object.assign({}, pf.st, { handle: name });
        await loadStatus().catch(() => {});
        at = [dispIn, dErr];
      }
      pf.st = Object.keys(body).length ? await api('/api/settings', { method: 'POST', body }) : await loadSettings();
      // A rename can clear the display name. What was typed since the click stays.
      if (dispIn.value.trim() === d) dispIn.value = pf.st.display || '';
      setProfile(pf.st);
      redraw('people');
      toast('Profile saved');
      loadStatus().catch(() => {});
    } catch (e) {
      if (here(at[0])) refuse(at[0], at[1], e.message);
      else toast('Could not save the profile: ' + e.message, 'err');
    }
    pf.saving = false;
    dirty(pf);
  });
}
/** Display name, role and handle. A refresh never overwrites what is being typed. */
function profileSections() {
  const dispIn = h('input', { id: 'st-display', 'aria-label': 'Display name', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false',
    'aria-describedby': 'st-display-err' });
  const roleIn = h('input', { id: 'st-role', 'aria-label': 'Role', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false',
    placeholder: 'For example product owner', 'aria-describedby': 'st-role-err' });
  const dErr = h('p', { class: 'err', id: 'st-display-err', role: 'alert' });
  const rErr = h('p', { class: 'err', id: 'st-role-err', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn btn-primary', id: 'st-save', disabled: true, tip: 'Keep name, role and handle',
    text: 'Save profile' });
  const handleIn = h('input', { id: 'st-handle', 'aria-label': 'Handle', type: 'text', maxlength: '48', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', 'aria-describedby': 'st-handle-err' });
  const hErr = h('p', { class: 'err', id: 'st-handle-err', role: 'alert' });
  const version = h('span', { class: 'set-d' });
  const copyVersion = copyBtn('version', () => 'murmur ' + pf.version);
  const away = () => h('p', { class: 'set-d', hidden: true, text: 'The broker is not running. These are the last known values.' });
  const pf = { dispIn, roleIn, handleIn, dErr, rErr, hErr, save, st: { display: '', role: '', handle: '' } };
  function fill(st) {
    if (pf.saving) return;
    const typing = !save.disabled || [dispIn, roleIn, handleIn].includes(document.activeElement);
    pf.st = st;
    if (!typing) { dispIn.value = st.display || ''; roleIn.value = st.role || ''; handleIn.value = st.handle || ''; }
    pf.version = st.version;
    version.textContent = st.version ? 'Version ' + st.version : 'Version unknown';
    copyVersion.hidden = !st.version;
    dirty(pf);
  }
  const doSave = saver(pf);
  handleIn.addEventListener('input', () => { hErr.textContent = ''; handleIn.removeAttribute('aria-invalid'); dirty(pf); });
  dispIn.addEventListener('input', () => { dErr.textContent = ''; dispIn.removeAttribute('aria-invalid'); dirty(pf); });
  roleIn.addEventListener('input', () => { rErr.textContent = ''; roleIn.removeAttribute('aria-invalid'); dirty(pf); });
  for (const i of [dispIn, roleIn, handleIn]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(); } });
  save.addEventListener('click', doSave);
  const profile = section('Profile',
    row('Display name', 'Shown to other agents and in the People list.', h('div', { class: 'field' }, dispIn, dErr), true),
    row('Role', 'Optional. What you do here.', h('div', { class: 'field' }, roleIn, rErr), true),
    row('Handle', 'Your address on the bus. Sessions write to you under this name.', h('div', { class: 'field' }, handleIn, hErr), true),
    h('div', { class: 'set-row end' }, save));
  const about = section('About',
    h('div', { class: 'set-row' }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: 'murmur' }),
      h('span', { class: 'set-copy' }, version, copyVersion)),
      h('button', { type: 'button', class: 'btn btn-outline btn-s', tip: withKey('Every key', KEY.help), onclick: openKeys }, icon('keyboard', 's'),
        'Keyboard shortcuts')));
  const notes = [profile, about].map((sec) => { const p = away(); sec.append(p); return [sec, p]; });
  const stale = (on) => notes.forEach(([sec, p]) => { sec.classList.toggle('stale', on); p.hidden = !on; });
  async function refresh() {
    try { fill(await loadSettings()); stale(false); } catch (_) {
      const o = peerOf(state.owner) || {};
      fill(state.settings || { handle: state.owner || '', display: o.display || '', role: o.role || '', version: '' });
      stale(true);
    }
  }
  return { profile, about, refresh };
}

function build(host) {
  const access = accessSection();
  const mine = profileSections();
  const notify = notifySection();
  const phone = phoneSection({ row, switchEl, section, btn });
  const assistant = assistantSection({ row, switchEl, section, btn });
  const work = workSection({ row, switchEl, section, btn });
  const entire = entireSection({ row, switchEl, section, btn });
  const pick = (value, label, options, onChange) => radioGroup(options, value, onChange, label, 'seg2');
  const delivery = [{ value: 'push', label: 'Push', tip: 'Wake them now' }, { value: 'notify', label: 'Notify', tip: 'They see it at their next turn' },
    { value: 'silent', label: 'Silent', tip: 'Stored, no notice' }];
  const left = [
    section('Appearance',
      row('Theme', null, pick(themePref(), 'Theme', [{ value: 'system', label: 'System', tip: 'Follow this computer' }, { value: 'light', label: 'Light',
        tip: 'Always light' },
        { value: 'dark', label: 'Dark', tip: 'Always dark' }], setThemePref)),
      row('Density', null, pick(prefs.density, 'Density', [{ value: 'comfortable', label: 'Comfortable', tip: 'More room between rows' }, { value: 'compact',
        label: 'Compact', tip: 'More rows on screen' }], (v) => {
        prefs.density = v;
        root.dataset.density = v;
        lsSet('murmur-density', v);
      }))),
    mine.profile,
    section('Composer',
      row('Default delivery', 'Used when you do not pick one. fyi and status still default to notify.', pick(prefs.mode, 'Default delivery', delivery, (v) => {
        prefs.mode = v;
        lsSet('murmur-mode', v);
      })),
      row('Send with', 'Shift Enter always adds a line.', pick(prefs.send, 'Send with',
        [{ value: 'mod', label: MOD + ' Enter', tip: 'Enter alone adds a line' }, { value: 'enter', label: 'Enter', tip: 'Enter alone sends' }], (v) => {
          prefs.send = v;
          lsSet('murmur-send', v === 'enter' ? 'enter' : null);
          paintSendHints();
        }))),
    notify.sec];
  const right = [mine.about, access.sec,
    section('People list',
      row('Show offline people', 'Expand the offline list by default.', switchEl('Show offline people by default', prefs.offline,
        'Off: they stay folded under one line', (v) => {
        prefs.offline = v;
        lsSet('murmur-offline', v ? '1' : null);
        setOfflineOpen(v);
        redraw('people');
      }))),
    exportSection()];
  host.append(h('div', { class: 'page-in' }, h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'For this machine and this browser.' }))),
    h('div', { class: 'duo' }, h('div', { class: 'col' }, left), h('div', { class: 'col' }, right)), phone.sec, assistant.sec, work.sec,
    entire.sec));
  return () => Promise.all([access.refresh(), mine.refresh(), notify.refresh(), phone.refresh(), assistant.refresh(), work.refresh(),
    entire.refresh()]);
}

let refresh = null;
const page = {
  id: 'settings',
  open(host) { if (!refresh) refresh = build(host); return refresh(); },
  refresh() { if (refresh) refresh(); },
};
export default page;

start(page);
