/* Settings: how the dashboard is reached, who you are, and how this browser looks and writes. */
import { MOD, h, icon, radioGroup, reduced } from './dom.js';
import { lsSet, prefs, themePref } from './prefs.js';
import { state } from './state.js';
import { DATE_SHORT, ago, now, peerOf } from './format.js';
import { api, key } from './api.js';
import { announce, confirmDialog, copyText, here, once, openKeys, toast } from './windows.js';
import { setThemePref } from './looks.js';
import { loadSettings, loadStatus } from './store.js';
import { paintSendHints } from './box-tools.js';
import { forgetDrafts } from './box.js';
import { renderPeers } from './sidebar.js';
import { lostKey } from './signin.js';

const row = (title, desc, control, full) => h('div', { class: 'set-row' + (full ? ' full' : '') }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: title }), desc ? h('span', { class: 'set-d', text: desc }) : null), control);
function switchEl(label, on, onChange) {
  const b = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-checked': String(on), 'aria-label': label }, h('i', { class: 'sw-k' }));
  b.addEventListener('click', () => { const v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(v)); onChange(v); });
  return b;
}
const section = (name, ...rows) => h('section', { class: 'set-sec', id: 'set-' + name.toLowerCase(), 'aria-label': name }, h('h2', { text: name }), h('div', { class: 'set-card' }, rows));

/** Access: the address, sharing, start with the computer, signed-in browsers and codes. */
function accessSection() {
  const sec = section('Access');
  const card = sec.lastChild;
  let a = null;
  let drawn = '';
  let editing = false;
  let moved = false;
  let code = null;
  const post = (path, body) => api(path, { method: 'POST', body });
  const reload = async () => { a = await api('/api/access'); paint(); };
  const fail = (e) => { toast(e.message, 'err'); paint(); reload().catch(() => {}); };
  const btn = (k, text, onclick, cls, label) => h('button', { type: 'button', class: 'btn btn-s ' + (cls || 'btn-outline'), 'data-k': k, 'aria-label': label, onclick, text });
  const focusK = (k) => { const n = card.querySelector('[data-k="' + k + '"]') || card.querySelector('[data-k]'); if (n) n.focus({ preventScroll: true }); };
  function addressRow() {
    const out = row('Address', 'Bookmark this. It never changes.', h('div', { class: 'set-ctl' },
      h('code', { class: 'set-code', text: a.address }),
      h('button', { type: 'button', class: 'icon-btn sm', 'data-k': 'copy', 'aria-label': 'Copy address', onclick: () => copyText(a.address, 'address') }, icon('copy', 's')),
      a.here ? btn('change', 'Change', () => { editing = !editing; paint(); if (editing) focusK('host'); }, 'btn-ghost') : null));
    if (moved) out.append(h('p', { class: 'set-d set-more', text: 'Open it and sign in there once. This one keeps working.' }));
    if (!editing || !a.here) return out;
    const input = h('input', { type: 'text', 'data-k': 'host', 'aria-label': 'Computer name', 'aria-describedby': 'st-host-err', maxlength: '253', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    input.value = a.host;
    const err = h('p', { class: 'err', id: 'st-host-err', role: 'alert' });
    const save = once(async (host) => {
      const old = a.address;
      try { a = await post('/api/access', { host }); } catch (e) {
        if (!here(input)) { toast('Could not change the address: ' + e.message, 'err'); return; }
        err.textContent = e.message; input.setAttribute('aria-invalid', 'true'); input.focus(); return;
      }
      editing = false;
      moved = a.address !== old;
      paint(); focusK('change');
      if (moved) announce('The address is now ' + a.address + '. Open it and sign in there once. This one keeps working.');
    });
    const typed = () => { if (input.value.trim()) save(input.value.trim()); };
    input.addEventListener('input', () => { err.textContent = ''; input.removeAttribute('aria-invalid'); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); typed(); } });
    out.append(h('div', { class: 'field set-more' }, input, err, h('div', { class: 'set-ctl' }, btn('save', 'Save', typed, 'btn-outline', 'Save name'), btn('default', 'Use the default', () => save(null), 'btn-ghost'))));
    return out;
  }
  function toggle(name, label, on) {
    if (!a.here) return h('span', { class: 'muted', text: on ? 'On' : 'Off' });
    const sw = switchEl(label, on, (v) => post('/api/access', { [name]: v }).then((next) => { a = next; paint(); }).catch(fail));
    sw.dataset.k = name;
    return sw;
  }
  async function signOut(b) {
    const used = key;
    if (b.you && !(await confirmDialog({ title: 'Sign out this browser?', text: 'You need a new code to sign in here again.', confirmLabel: 'Sign out' }))) return;
    try { await post('/api/access/signout', { id: b.id }); } catch (e) { if (e.status !== 404) { fail(e); return; } }
    if (b.you) { forgetDrafts(); lostKey(used); return; }
    toast('Signed out ' + b.name);
    reload().catch(fail);
  }
  const browserRow = (b) => row(b.name, (b.you ? 'This browser, signed in ' : 'Signed in ') + DATE_SHORT.format(b.createdAt) + (b.you ? '' : ', last used ' + ago(b.usedAt)),
    h('div', { class: 'set-ctl' }, b.you ? h('span', { class: 'muted', text: 'now' }) : null,
      a.here || b.you ? btn('out:' + b.id, 'Sign out', () => signOut(b), 'btn-ghost', 'Sign out ' + b.name) : null));
  function deviceRow() {
    const out = row('Add a device', 'Open the address there and enter a code.', a.here ? btn('code', 'Show a code', async () => {
      try { code = await post('/api/access/code', {}); } catch (e) { fail(e); return; }
      paint();
      announce('Code ' + code.code.split('').join(' ') + '. Works once, for 10 minutes');
    }) : null);
    if (code && code.expiresAt > now()) out.append(h('div', { class: 'set-more' }, h('p', { class: 'code', text: code.code }), h('p', { class: 'set-d', text: 'Works once, for 10 minutes' })));
    if (!a.sharing) out.append(h('p', { class: 'set-d set-more', text: 'Turn on sharing so other devices can reach this computer.' }));
    return out;
  }
  function paint() {
    drawn = JSON.stringify(a);
    const had = card.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    card.replaceChildren(...[
      addressRow(),
      row('Share on the local network', 'Other devices can open this address and sign in with a code. Traffic is not encrypted, so use it on a network you trust.', toggle('sharing', 'Share on the local network', a.sharing)),
      a.atLogin == null ? null : row('Start with the computer', 'Keeps this page available after a restart. Takes effect at your next login.', toggle('atLogin', 'Start with the computer', a.atLogin)),
      ...a.browsers.slice().sort((x, y) => y.you - x.you).map(browserRow),
      deviceRow(),
      a.here ? null : h('p', { class: 'set-note', text: 'Change these on the computer that runs murmur.' }),
    ].filter(Boolean));
    if (had) focusK(had);
  }
  async function refresh() {
    let next;
    try { next = await api('/api/access'); } catch (e) { if (!a) card.replaceChildren(row('Not available', e.message, null)); return; }
    // A repaint would drop the name being typed; an unchanged answer is not worth one.
    if (editing || JSON.stringify(next) === drawn) return;
    a = next;
    paint();
  }
  return { sec, refresh };
}

/** Display name and role. A refresh never overwrites what is being typed. */
function profileSections() {
  const dispIn = h('input', { id: 'st-display', 'aria-label': 'Display name', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'st-display-err' });
  const roleIn = h('input', { id: 'st-role', 'aria-label': 'Role', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: 'For example product owner', 'aria-describedby': 'st-role-err' });
  const dErr = h('p', { class: 'err', id: 'st-display-err', role: 'alert' });
  const rErr = h('p', { class: 'err', id: 'st-role-err', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn btn-primary', id: 'st-save', disabled: true, text: 'Save profile' });
  const handle = h('code', { class: 'set-code' });
  const version = h('span', { class: 'set-d' });
  const away = () => h('p', { class: 'set-d', hidden: true, text: 'The broker is not running. These are the last known values.' });
  let st = { display: '', role: '' };
  const dirty = () => { save.disabled = dispIn.value.trim() === (st.display || '') && roleIn.value.trim() === (st.role || ''); };
  function fill(next) {
    const typing = !save.disabled || document.activeElement === dispIn || document.activeElement === roleIn;
    st = next;
    if (!typing) { dispIn.value = st.display || ''; roleIn.value = st.role || ''; }
    handle.textContent = st.handle || state.owner || 'unknown';
    version.textContent = st.version ? 'Version ' + st.version : 'Version unknown';
    dirty();
  }
  const doSave = once(async () => {
    if (save.disabled) return;
    const d = dispIn.value.trim();
    const r = roleIn.value.trim();
    dErr.textContent = ''; rErr.textContent = '';
    dispIn.removeAttribute('aria-invalid'); roleIn.removeAttribute('aria-invalid');
    if (!d) { dErr.textContent = 'Enter the name other agents should see.'; dispIn.setAttribute('aria-invalid', 'true'); dispIn.focus(); return; }
    if (d.length > 60) { dErr.textContent = 'Keep the name to 60 characters or fewer.'; dispIn.setAttribute('aria-invalid', 'true'); dispIn.focus(); return; }
    if (r.length > 60) { rErr.textContent = 'Keep the role to 60 characters or fewer.'; roleIn.setAttribute('aria-invalid', 'true'); roleIn.focus(); return; }
    save.disabled = true;
    try {
      const body = {};
      if (d !== (st.display || '')) body.display = d;
      if (r !== (st.role || '')) body.role = r;
      st = await api('/api/settings', { method: 'POST', body });
      state.settings = st;
      const me = peerOf(state.owner);
      if (me) { me.display = st.display || null; me.role = st.role || null; }
      renderPeers();
      toast('Profile saved');
      loadStatus().catch(() => {});
    } catch (e) {
      if (here(dispIn)) { dErr.textContent = e.message; dispIn.setAttribute('aria-invalid', 'true'); }
      else toast('Could not save the profile: ' + e.message, 'err');
    }
    dirty();
  });
  dispIn.addEventListener('input', () => { dErr.textContent = ''; dispIn.removeAttribute('aria-invalid'); dirty(); });
  roleIn.addEventListener('input', () => { rErr.textContent = ''; roleIn.removeAttribute('aria-invalid'); dirty(); });
  for (const i of [dispIn, roleIn]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(); } });
  save.addEventListener('click', doSave);
  const profile = section('Profile',
    row('Display name', 'Shown to other agents and in the sidebar.', h('div', { class: 'field' }, dispIn, dErr), true),
    row('Role', 'Optional. What you do here.', h('div', { class: 'field' }, roleIn, rErr), true),
    row('Handle', 'Your address on the bus. It cannot be changed.', handle),
    h('div', { class: 'set-row end' }, save));
  const about = section('About',
    h('div', { class: 'set-row' }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: 'murmur' }), version),
      h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: openKeys }, icon('keyboard', 's'), 'Keyboard shortcuts')));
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
  const pick = (value, label, options, onChange) => radioGroup(options, value, onChange, label, 'seg2');
  const delivery = [{ value: 'push', label: 'Push' }, { value: 'notify', label: 'Notify' }, { value: 'silent', label: 'Silent' }];
  const sections = [
    access.sec,
    mine.profile,
    section('Appearance',
      row('Theme', null, pick(themePref(), 'Theme', [{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], setThemePref)),
      row('Density', null, pick(prefs.density, 'Density', [{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }], (v) => { prefs.density = v; root.dataset.density = v; lsSet('murmur-density', v); }))),
    section('Composer',
      row('Default delivery', 'Used when you do not pick one. fyi and status still default to notify.', pick(prefs.mode, 'Default delivery', delivery, (v) => { prefs.mode = v; lsSet('murmur-mode', v); })),
      row('Send with', 'Shift Enter always adds a line.', pick(prefs.send, 'Send with', [{ value: 'mod', label: MOD + ' Enter' }, { value: 'enter', label: 'Enter' }], (v) => { prefs.send = v; lsSet('murmur-send', v === 'enter' ? 'enter' : null); paintSendHints(); }))),
    section('Sidebar',
      row('Show offline people', 'Expand the offline list by default.', switchEl('Show offline people by default', prefs.offline, (v) => { prefs.offline = v; lsSet('murmur-offline', v ? '1' : null); state.offlineOpen = v; renderPeers(); }))),
    mine.about,
  ];
  // Section links: buttons, since an address after # names a page.
  const links = sections.map((sec) => h('button', { type: 'button', text: sec.getAttribute('aria-label'), onclick: () => { sec.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' }); mark(sec); } }));
  const mark = (sec) => sections.forEach((s, i) => { if (s === sec) links[i].setAttribute('aria-current', 'true'); else links[i].removeAttribute('aria-current'); });
  host.addEventListener('scroll', () => {
    const end = host.scrollTop + host.clientHeight >= host.scrollHeight - 2;
    const top = host.getBoundingClientRect().top + 80;
    mark(end && host.scrollTop ? sections[sections.length - 1] : sections.filter((s) => s.getBoundingClientRect().top <= top).pop() || sections[0]);
  }, { passive: true });
  mark(sections[0]);
  host.append(h('div', { class: 'page-in' }, h('p', { class: 'muted', text: 'For this machine and this browser.' }),
    h('div', { class: 'setw' }, h('nav', { 'aria-label': 'Sections' }, links), h('div', null, sections))));
  return () => Promise.all([access.refresh(), mine.refresh()]);
}

let refresh = null;
export default {
  id: 'settings',
  label: 'Settings',
  icon: 'gear',
  key: null,
  title: () => 'Settings',
  open(host) { if (!refresh) refresh = build(host); return refresh(); },
  refresh() { if (refresh) refresh(); },
  leave() {},
};
