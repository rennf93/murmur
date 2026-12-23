/* The shared data of the page. */

export const state = {
  peers: [], peerMap: new Map(), owner: null, skew: 0, peerQ: '', offlineOpen: false,
  threads: [], hasMore: false, index: new Map(),
  inbox: null, groups: [],
  view: 'waiting', person: null, kinds: new Set(),
  sel: null, thread: null, pane: 'list',
  loading: { peers: true, list: true }, offline: false,
  stale: false, dock: null, loadSeq: 0, themeDark: false,
  tfilter: 'unarchived', picked: new Set(), anchorPick: null,
  latest: new Map(), tgroups: new Map(), settings: null, enter: true, seen: new Set(), fresh: new Set(),
  seenKinds: new Set(), listFailed: false, groupsSeen: false, since: null,
};
