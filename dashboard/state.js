/* The shared data of the page. */

const drawers = {};
/** The module that draws a part says so, at its own top level. */
export function onRedraw(part, fn) { (drawers[part] ||= []).push(fn); }
/** Called from below the drawing modules. Nobody draws it: nothing happens. */
export function redraw(part, ...args) { for (const fn of drawers[part] || []) fn(...args); }

export const state = {
  peers: [], peerMap: new Map(), owner: null, skew: 0, peerQ: '', offlineOpen: false,
  threads: [], hasMore: false, index: new Map(),
  inbox: null, groups: [], pins: null,
  view: 'waiting', people: false, person: null, kinds: new Set(), words: '',
  sel: null, thread: null, pane: 'list',
  loading: { peers: true, list: true }, offline: false,
  stale: false, dock: null, themeDark: false,
  tfilter: 'unarchived', picked: new Set(),
  latest: new Map(), tgroups: new Map(), settings: null,
  health: null, healthError: null,
  listFailed: false, groupsSeen: false, tags: false,
};
