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

/** The current address: the page and what follows it, without a last slash (the demo lies in a folder). */
export function where() {
  const [page, ...args] = location.pathname.slice(ROOT.length).replace(/\/$/, '').split('/').map(decodeURIComponent);
  return { page, args };
}
export function visit(address, { replace = false } = {}) {
  location[replace ? 'replace' : 'assign'](address);
}
