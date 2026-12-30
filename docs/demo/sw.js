/* The dashboard has one address for each page, and a static site has no server to answer them: this puts the
   same document together as `src/dashboard.ts` does, from the same files, with fake.js in front. */
const ROUTES = [
  ['overview', /^overview$/], ['chat', /^chat(\/t\d+(\/m\d+)?)?$/], ['groups', /^groups$/],
  ['group', /^group\/[^/]+(\/(threads|conversation|topics|decisions|members|settings))?$/, 'groups'],
  ['sessions', /^sessions(\/archived)?$/], ['session', /^session\/[^/]+(\/rename)?$/, 'sessions'],
  ['entire', /^entire(\/reviews|\/memories|\/agents|\/review\/[^/]+\/[^/]+\/\d+)?$/],
  ['usage', /^usage$/], ['health', /^health$/], ['settings', /^settings$/], ['search', /^search$/, ''],
  ['map', /^map(\/(t\d+|@[^/]+|[^/]+))?$/],
];

/** The page of a path below the demo's folder, and the rail entry it marks. */
function pageAt(path) {
  const found = ROUTES.find(([, at]) => at.test(path.replace(/\/$/, '')));
  return found ? { page: found[0], rail: found[2] ?? found[0] } : { page: 'missing', rail: '' };
}

function assemble(frame, piece, { page, rail }, root) {
  const swap = (html, find, text) => html.replace(find, () => text);
  let html = frame;
  if (rail) html = swap(html, ' href="%ROOT%' + rail + '"', ' href="%ROOT%' + rail + '" aria-current="page"');
  if (page !== 'chat') {
    html = swap(html, 'href="#threadlist">Skip to threads', 'href="#page-' + page + '">Skip to content');
  }
  html = swap(html, '<!--title-->', /<title>.*<\/title>/.exec(piece)[0]);
  html = swap(html, '<!--main-->', /<main[\s>][\s\S]*<\/main>/.exec(piece)[0]);
  html = swap(html, '<!--script-->', /(?:<link rel="modulepreload"[^>]*>\n)*<script .*<\/script>/.exec(piece)[0]);
  html = swap(html, '<!--heading-->', /<title>(.*?)(?: - murmur)?<\/title>/.exec(piece)[1]);
  return html.replace('<script src="%ROOT%theme.js">', '<script src="%ROOT%fake.js"></script>\n$&').replaceAll('%ROOT%', root);
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const root = new URL('./', self.location.href).pathname;
  const path = new URL(e.request.url).pathname;
  if (e.request.mode !== 'navigate' || !path.startsWith(root) || path === root) return;
  const at = pageAt(path.slice(root.length));
  const read = (file) => fetch(root + file).then((r) => r.text());
  e.respondWith(Promise.all([read('frame.html'), read('pages/' + at.page + '.html')])
    .then(([frame, piece]) => new Response(assemble(frame, piece, at, root), { headers: { 'content-type': 'text/html; charset=utf-8' } })));
});
