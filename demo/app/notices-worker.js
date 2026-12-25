/* The browser runs this beside the pages. A notification a page shows itself is gone with the page; these stay, and every tab shares them. */
// By conversation, so a question comes back in the place of one in the thread that went on. A page older than this file names the thread alone.
const tagOf = (w) => 'murmur-thread-' + (w.conversation ?? w.threadId);
// The dashboard's own: the demo shares its address with the docs.
const ROOT = new URL('.', self.location.href).href;
const tabs = async () => (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((t) => t.url.startsWith(ROOT));

/* waiting: the newest question of each conversation that waits for an answer. told: up to which message this browser was told.
   upTo: the newest message that page knows of, for its inbox may be older than another tab's. */
async function draw({ told, upTo, waiting }) {
  const standing = await self.registration.getNotifications();
  const stays = new Set(waiting.map(tagOf));
  for (const n of standing) if (n.data.id <= upTo && !stays.has(n.tag)) n.close();
  if ((await tabs()).some((t) => t.focused)) return;
  for (const w of waiting) {
    const { threadId, id, title, body, url } = w;
    const tag = tagOf(w);
    const there = standing.find((n) => n.tag === tag);
    // Another tab may have told of it a moment ago.
    const news = id > told && !(there?.data.id >= id);
    // Without a sound: the new words of a question asked again, or the older question once the newer one is answered.
    const other = there && there.data.id <= upTo && (there.data.id !== id || there.body !== body);
    if (news || other) await self.registration.showNotification(title, { tag, body, renotify: news, data: { threadId, id, url } });
  }
}
async function open({ threadId, id, url }) {
  const [last] = await tabs();
  if (!last) return self.clients.openWindow(url);
  last.postMessage({ threadId, id });
  return last.focus();
}

let turn = Promise.resolve();
self.addEventListener('message', (e) => {
  turn = turn.then(() => draw(e.data)).catch(() => { /* the system refused one: the next goes on */ }).then(() => e.ports[0].postMessage(0));
  e.waitUntil(turn);
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data));
});
self.addEventListener('install', (e) => e.waitUntil(self.skipWaiting()));
