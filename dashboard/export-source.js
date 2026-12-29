/* What an export reads, asked of the dashboard server: the source of export-read.js in a browser. No DOM; get(path) is handed in. */

import { ExportError, OLD } from './export-read.js';

// The broker's largest page of threads and of hits (THREADS_MAX, SEARCH_MAX).
const PAGE = 50;
const query = (fields) => String(new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== '')));

export function apiSource(get) {
  const search = async ({ query: q, group, kinds, sender, threadId, sinceMs, current, sort }, offset) => {
    const page = await get('/api/search?' + query({
      q, group, kinds: kinds?.join(','), sender, threadId, since: sinceMs, current: current ? 1 : undefined, sort, offset, limit: PAGE }));
    // An older broker gives no total and does not page: what it gave must not pass for all of it.
    if (page.total === undefined) throw new ExportError(OLD);
    return page;
  };
  // There is no route for the messages in order: a hit says what replaced it, wherever that one stands.
  async function replaced(threads) {
    const found = new Map();
    for (const { threadId } of threads) {
      let offset = 0;
      let page;
      do {
        page = await search({ query: '', threadId, sort: 'new' }, offset);
        for (const hit of page.hits) if (hit.supersededBy !== undefined) found.set(hit.id, hit.supersededBy);
        offset += page.hits.length;
      } while (page.hits.length > 0 && offset < page.total);
    }
    return found;
  }
  return {
    threads: ({ group, participant, before }) => get('/api/threads?' + query({
      limit: PAGE, group, participant, beforeAt: before?.lastAt, beforeId: before?.threadId })),
    thread: (threadId) => get('/api/thread?' + query({ threadId, since: -1, full: 1 })),
    search,
    replaced,
    status: () => get('/api/status'),
    groups: () => get('/api/groups'),
    usage: ({ days, group, session, day }) => get('/api/usage?' + query({ days, group, session, day })),
    health: () => get('/api/health'),
    inbox: (handle) => get('/api/inbox?' + query({ handle })),
    map: (sinceMs, tree) => get('/api/map?' + query({ since: sinceMs, tree: tree ? 1 : undefined })),
    commits: (of) => get('/api/commits?' + query(of)),
    commit: ({ repo, sha }) => get('/api/commit?' + query({ repo, sha })),
  };
}
