/* The only file that knows an address. Each starts with the root that <html data-root> names, read once: a later
   pushState must not move it. */
export const ROOT = new URL(document.documentElement.dataset.root || './', location.href).pathname;

export const thread = (id, msg) => ROOT + 'chat/t' + id + (msg ? '/m' + msg : '');
export const chat = () => ROOT + 'chat';
export const groups = () => ROOT + 'groups';
export const group = (name, tab) => ROOT + 'group/' + name + (tab ? '/' + tab : '');
export const sessions = (archived) => ROOT + 'sessions' + (archived ? '/archived' : '');
export const session = (handle, rename) => ROOT + 'session/' + handle + (rename ? '/rename' : '');
export const settings = () => ROOT + 'settings';
export const overview = () => ROOT + 'overview';
export const usage = () => ROOT + 'usage';
export const health = () => ROOT + 'health';

/** The current address: the page and what follows it, without a last slash (the demo lies in a folder). */
export function where() {
  const [page, ...args] = location.pathname.slice(ROOT.length).replace(/\/$/, '').split('/').map(decodeURIComponent);
  return { page, args };
}
/** Where the address `/` goes: a sign-in code comes along, an address of the old form goes to its new one. */
export function forwardTo(hash, last) {
  const known = ['chat', 'groups', 'sessions', 'usage', 'health', 'settings'].includes(last);
  const page = known ? ROOT + last : overview();
  if (hash.startsWith('#/') && hash.length > 2) {
    // Whoever made the link wrote the rest: `//host` and `\host` would leave for that site.
    const to = new URL(ROOT + hash.slice(2), location.href);
    return to.origin === location.origin && to.pathname.startsWith(ROOT) && !to.pathname.startsWith('//') ? to.pathname : page;
  }
  return hash.startsWith('#code=') ? page + hash : page;
}
export function visit(address, { replace = false } = {}) {
  location[replace ? 'replace' : 'assign'](address);
}
