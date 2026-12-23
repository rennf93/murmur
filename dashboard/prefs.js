/* What this browser keeps: its storage, the owner's local choices. theme.js applies what must show before the first paint. */

export const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
export const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* private mode */ } };
// Local preferences: density, composer defaults, sidebar. Theme keeps its own key.
export const prefs = {
  density: lsGet('murmur-density') === 'compact' ? 'compact' : 'comfortable',
  mode: ['push', 'notify', 'silent'].includes(lsGet('murmur-mode')) ? lsGet('murmur-mode') : 'push',
  send: lsGet('murmur-send') === 'enter' ? 'enter' : 'mod',
  offline: lsGet('murmur-offline') === '1',
};
export const themePref = () => (lsGet('murmur-theme') === 'dark' ? 'dark' : lsGet('murmur-theme') === 'light' ? 'light' : 'system');
