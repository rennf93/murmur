/* The keys, written once: onKey() acts on them, the shortcuts window lists them and the tooltips name them. No DOM. */
export const KEY = { next: 'j', prev: 'k', pick: 'x', resolve: 'R', archive: 'E', list: '[', info: ']', reply: 'r', compose: 'c', done: 'e',
  approve: 'a', pin: 'p', waiting: 'w', go: 'g', search: '/', help: '?' };
/** After KEY.go: the place to go to. */
export const GO = { overview: 'o', map: 'm', search: 'f', chat: 'c', groups: 'r', sessions: 's', entire: 'e', usage: 'u', health: 'h', waiting: 'w', all: 'a' };
/** A key as a reader types it: a capital needs Shift. It never breaks over two lines. */
export const withKey = (text, key) => text + ' (' + (/^[A-Z]$/.test(key) ? 'Shift\u00a0' : '') + key + ')';
export const withGo = (text, key) => withKey(text, KEY.go + '\u00a0' + key);
