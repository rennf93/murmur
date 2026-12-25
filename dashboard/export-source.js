/* What an export reads, asked of the dashboard server: the source of export-read.js in a browser. No DOM; get(path) is handed in. */

// The broker's largest page of threads and of hits (THREADS_MAX, SEARCH_MAX).
const PAGE = 50;
const query = (fields) => String(new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== '')));

export function apiSource(get) {
  const search = ({ query: q, group, kinds, sender, threadId, sinceMs, current, sort }, offset) => get('/api/search?' + query({
    q, group, kinds: kinds?.join(','), sender, threadId, since: sinceMs, current: current ? 1 : undefined, sort, offset, limit: PAGE }));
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
    usage: ({ days, group, session }) => get('/api/usage?' + query({ days, group, session })),
    health: () => get('/api/health'),
    map: (sinceMs) => get('/api/map?' + query({ since: sinceMs })),
  };
}
