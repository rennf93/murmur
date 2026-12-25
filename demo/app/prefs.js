/* What this browser keeps: its storage, the owner's local choices. theme.js applies what must show before the first paint. */

export const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
export const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* private mode */ } };
// Local preferences: density, composer defaults, what of Chat is folded away. Theme keeps its own key.
export const prefs = {
  density: lsGet('murmur-density') === 'compact' ? 'compact' : 'comfortable',
  mode: ['push', 'notify', 'silent'].includes(lsGet('murmur-mode')) ? lsGet('murmur-mode') : 'push',
  send: lsGet('murmur-send') === 'enter' ? 'enter' : 'mod',
  offline: lsGet('murmur-offline') === '1',
  layout: Object.fromEntries(['groups', 'sessions', 'members', 'usage'].map((list) => [list, lsGet('murmur-' + list + '-as') === 'cards' ? 'cards' : 'table'])),
  list: lsGet('murmur-list-open') !== '0',
  noPaths: lsGet('murmur-export-no-paths') === '1', // an export leaves out folders and session ids
  info: { 1: true, 0: false }[lsGet('murmur-info-open')] ?? null, // null: as wide as the window says
  shut: new Set((lsGet('murmur-sections') || '').split(' ').filter(Boolean)), // folded sections of the details
};
export function foldSection(id, shut) {
  if (shut) prefs.shut.add(id); else prefs.shut.delete(id);
  lsSet('murmur-sections', [...prefs.shut].join(' '));
}
export function setLayout(list, as) {
  prefs.layout[list] = as;
  lsSet('murmur-' + list + '-as', as === 'cards' ? 'cards' : null);
}
export function setNoPaths(on) {
  prefs.noPaths = on;
  lsSet('murmur-export-no-paths', on ? '1' : null);
}
// Read each time: a switch in one tab holds in the others.
export const notifyOn = () => lsGet('murmur-notify') === '1';
export const setNotify = (on) => lsSet('murmur-notify', on ? '1' : null);
export const themePref = () => (lsGet('murmur-theme') === 'dark' ? 'dark' : lsGet('murmur-theme') === 'light' ? 'light' : 'system');
