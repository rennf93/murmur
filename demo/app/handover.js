/* What one page leaves for the next, read once at the start of the next document. */
import { visit } from './links.js';
import { toast } from './windows.js';

const NAME = 'murmur-next';
const stored = () => {
  try { return JSON.parse(sessionStorage.getItem(NAME)) || {}; } catch (_) { return {}; }
};
export const handed = stored();
try { sessionStorage.removeItem(NAME); } catch (_) { /* private mode */ }
export function hand(more) {
  try { sessionStorage.setItem(NAME, JSON.stringify({ ...stored(), ...more })); } catch (_) { /* private mode */ }
}
/** What was done is said once: by the page that comes if this one is left, `leave = { to, replace, ...handed }`, or here. */
export function tell(msg, leave) {
  if (!leave) { toast(msg); return; }
  const { to, replace, ...more } = leave;
  hand({ ...more, toast: msg });
  visit(to, { replace });
}
