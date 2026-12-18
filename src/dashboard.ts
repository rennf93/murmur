import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MESSAGE_KINDS, MurmurError } from './protocol.js';
import type { MessageFull, ThreadListEntry, ThreadResult } from './protocol.js';

// The local web dashboard: a node:http server on 127.0.0.1 in front of one
// owner-registered broker client. The token rides in the URL fragment (never
// sent by the browser), every /api request must present it, and agent text is
// only ever put into the page with textContent.

// Anything with a request method works: MurmurClient, or a fake in tests.
export interface DashboardClient {
  request<T>(msg: object): Promise<T>;
}

export interface DashboardOptions {
  port: number;
  // Default: a fresh random 32-byte hex token.
  token?: string;
  pollMs?: number;
  pingMs?: number;
}

export interface Dashboard {
  server: Server;
  port: number;
  token: string;
  // One tail poll, fanned out to every open stream. Normally timer-driven.
  poll(): Promise<void>;
  close(): Promise<void>;
}

const BODY_LIMIT = 64 * 1024;
const BACKFILL = 200;

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function tokenOk(given: string | null | undefined, token: string): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function int(q: URLSearchParams, name: string): number | undefined {
  const v = q.get(name);
  if (v === null || v === '') {
    return undefined;
  }
  const n = Number(v);
  if (!Number.isInteger(n)) {
    throw new MurmurError('bad_request', name + ' must be an integer');
  }
  return n;
}

function flag(q: URLSearchParams, name: string): boolean {
  const v = q.get(name);
  return v === '1' || v === 'true';
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  let over = false;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // Keep draining so the 413 reaches a client that is still uploading.
    if (size > BODY_LIMIT) {
      over = true;
    } else {
      chunks.push(chunk as Buffer);
    }
  }
  if (over) {
    throw new HttpError(413, 'too_large', 'body over ' + String(BODY_LIMIT) + ' bytes');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new MurmurError('bad_request', 'body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new MurmurError('bad_request', 'body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || v.length === 0) {
    throw new MurmurError('bad_request', name + ' must be a non-empty string');
  }
  return v;
}

export async function startDashboard(client: DashboardClient, opts: DashboardOptions): Promise<Dashboard> {
  const token = opts.token ?? randomBytes(32).toString('hex');
  const pollMs = opts.pollMs ?? 1000;
  const pingMs = opts.pingMs ?? 15_000;
  let port = opts.port;
  const streams = new Set<ServerResponse>();
  let lastId: number | null = null;
  let polling = false;
  let pollTimer: NodeJS.Timeout | null = null;
  let pingTimer: NodeJS.Timeout | null = null;

  // A new page gets recent history: start BACKFILL ids below the newest.
  const newestId = async (): Promise<number> => {
    const threads = await client.request<ThreadListEntry[]>({ type: 'threads', limit: 1 });
    const first = threads[0];
    if (first === undefined) {
      return 0;
    }
    const t = await client.request<ThreadResult>({ type: 'thread', threadId: first.threadId, sinceSeq: null, full: false });
    return t.messages.reduce((max, m) => Math.max(max, m.id), 0);
  };

  const poll = async (): Promise<void> => {
    if (polling) {
      return;
    }
    polling = true;
    try {
      lastId ??= Math.max(0, (await newestId()) - BACKFILL);
      const r = await client.request<{ messages: Array<MessageFull & { recipients: string[] }> }>({
        type: 'tail',
        afterId: lastId,
        limit: BACKFILL,
      });
      for (const m of r.messages) {
        lastId = m.id;
        const frame = 'event: message\ndata: ' + JSON.stringify(m) + '\n\n';
        for (const s of streams) {
          s.write(frame);
        }
      }
    } catch {
      // A broker hiccup skips this tick; a dead connection ends the process (cli.ts).
    } finally {
      polling = false;
    }
  };

  const stopTimers = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      clearInterval(pingTimer as NodeJS.Timeout);
      pollTimer = null;
      pingTimer = null;
    }
  };

  const openStream = (res: ServerResponse): void => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': ok\n\n');
    streams.add(res);
    res.on('close', () => {
      streams.delete(res);
      if (streams.size === 0) {
        stopTimers();
      }
    });
    if (pollTimer === null) {
      pollTimer = setInterval(() => void poll(), pollMs);
      pingTimer = setInterval(() => {
        for (const s of streams) {
          s.write(': ping\n\n');
        }
      }, pingMs);
    }
  };

  const route = async (method: string, path: string, q: URLSearchParams, req: IncomingMessage): Promise<unknown> => {
    if (method === 'GET') {
      switch (path) {
        case '/api/threads': {
          const limit = int(q, 'limit');
          return client.request({ type: 'threads', ...(limit === undefined ? {} : { limit }) });
        }
        case '/api/thread': {
          const threadId = int(q, 'threadId');
          if (threadId === undefined) {
            throw new MurmurError('bad_request', 'threadId is required');
          }
          const around = int(q, 'around');
          const radius = int(q, 'radius');
          return client.request({
            type: 'thread',
            threadId,
            sinceSeq: null,
            full: flag(q, 'full'),
            ...(around === undefined ? {} : { around }),
            ...(radius === undefined ? {} : { radius }),
          });
        }
        case '/api/search': {
          const query = (q.get('q') ?? '').trim();
          if (query.length === 0) {
            return { hits: [] };
          }
          const kinds = (q.get('kinds') ?? '').split(',').filter((k) => k.length > 0);
          const sender = q.get('sender') ?? '';
          const threadId = int(q, 'threadId');
          const limit = int(q, 'limit');
          return client.request({
            type: 'search',
            query,
            ...(kinds.length === 0 ? {} : { kinds }),
            ...(sender === '' ? {} : { sender }),
            ...(threadId === undefined ? {} : { threadId }),
            ...(flag(q, 'current') ? { current: true } : {}),
            ...(limit === undefined ? {} : { limit }),
          });
        }
        case '/api/status':
          return client.request({ type: 'status' });
        default:
          break;
      }
    } else if (method === 'POST' && (path === '/api/send' || path === '/api/reply')) {
      const b = await readJson(req);
      const optional = (name: string): Record<string, unknown> => (b[name] === undefined ? {} : { [name]: b[name] });
      if (path === '/api/reply') {
        return client.request({ type: 'reply', messageId: b.messageId, body: str(b.body, 'body'), ...optional('verdict') });
      }
      if (!Array.isArray(b.to) || b.to.length === 0 || !b.to.every((t) => typeof t === 'string')) {
        throw new MurmurError('bad_request', 'to must be a non-empty array of strings');
      }
      return client.request({
        type: 'send',
        threadId: typeof b.threadId === 'number' ? b.threadId : null,
        to: b.to,
        body: str(b.body, 'body'),
        ...optional('kind'),
      });
    }
    throw new HttpError(404, 'not_found', 'no such route');
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // DNS rebinding: a page on another origin that resolves to 127.0.0.1 still sends its own Host.
    const host = req.headers.host;
    if (host !== '127.0.0.1:' + String(port) && host !== 'localhost:' + String(port)) {
      throw new HttpError(403, 'forbidden', 'bad Host header');
    }
    const url = new URL(req.url as string, 'http://localhost');
    const method = req.method as string;
    if (method === 'GET' && url.pathname === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
      });
      res.end(PAGE);
      return;
    }
    // EventSource cannot set headers, so the stream also takes ?t=.
    const bearer = req.headers.authorization?.startsWith('Bearer ') === true ? req.headers.authorization.slice(7) : null;
    const given = url.pathname === '/api/stream' ? (url.searchParams.get('t') ?? bearer) : bearer;
    if (!url.pathname.startsWith('/api/')) {
      throw new HttpError(404, 'not_found', 'no such route');
    }
    if (!tokenOk(given, token)) {
      throw new HttpError(401, 'auth_required', 'missing or wrong token');
    }
    if (method === 'GET' && url.pathname === '/api/stream') {
      openStream(res);
      return;
    }
    sendJson(res, 200, await route(method, url.pathname, url.searchParams, req));
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) {
        res.destroy();
      } else if (e instanceof HttpError) {
        sendJson(res, e.status, { error: { code: e.code, message: e.message } });
      } else if (e instanceof MurmurError) {
        sendJson(res, 400, { error: { code: e.code, message: e.message } });
      } else {
        sendJson(res, 500, { error: { code: 'internal', message: 'internal error' } });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', resolve);
  });
  port = (server.address() as AddressInfo).port;

  return {
    server,
    port,
    token,
    poll,
    close: async (): Promise<void> => {
      stopTimers();
      for (const s of streams) {
        s.end();
      }
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}

// Page text is built with the DOM only (el() and textContent): agent text is untrusted.
const PAGE_TEMPLATE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>murmur</title>
<style>
*{box-sizing:border-box}
body{margin:0;height:100vh;display:flex;flex-direction:column;background:#14161a;color:#d8dce2;font:13px system-ui,sans-serif}
#presence{display:flex;gap:6px;flex-wrap:wrap;padding:6px 10px;background:#1b1e24;border-bottom:1px solid #2a2e36}
.peer{padding:2px 8px;border-radius:10px;background:#242831;font-size:12px}
.peer.busy{border:1px solid #d9a441}.peer.idle,.peer.online{border:1px solid #4caf7d}.peer.offline,.peer.presumed-offline{border:1px solid #555;color:#888}
#cols{flex:1;display:flex;min-height:0}
#left{width:300px;border-right:1px solid #2a2e36;display:flex;flex-direction:column;min-height:0}
#search{display:flex;gap:4px;padding:6px}
#search input{flex:1}
#lists{flex:1;overflow:auto}
#center{flex:1;display:flex;flex-direction:column;min-width:0}
#messages{flex:1;overflow:auto;padding:8px 12px}
input,select,textarea,button{background:#20242c;color:#d8dce2;border:1px solid #333944;border-radius:4px;padding:4px 6px;font:inherit}
button{cursor:pointer}button:hover{background:#2b303a}
.row{padding:6px 10px;border-bottom:1px solid #22262d;cursor:pointer}
.row:hover{background:#1d2128}.row.sel{background:#232a36}
.row .meta{color:#8b93a1;font-size:11px}
h4{margin:8px 10px 2px;color:#8b93a1;font-weight:600;font-size:11px;text-transform:uppercase}
.msg{margin-bottom:10px;padding:6px 8px;background:#1b1e24;border-left:3px solid #333944;border-radius:3px}
.msg.hit{border-left-color:#d9a441}
.msg .head{display:flex;gap:8px;align-items:baseline;color:#8b93a1;font-size:11px}
.msg .who{color:#7cb7ff;font-weight:600}
.kind{padding:0 5px;border-radius:3px;background:#2d3340;color:#c9b6ff}
.msg pre{margin:4px 0 0;white-space:pre-wrap;word-break:break-word;font:12px ui-monospace,Menlo,monospace}
#compose{display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start;padding:8px;border-top:1px solid #2a2e36;background:#1b1e24}
#compose textarea{flex:1 1 300px;min-height:54px;font-family:ui-monospace,Menlo,monospace}
#replying{color:#d9a441;font-size:12px}
</style></head><body>
<div id="presence"></div>
<div id="cols">
 <div id="left">
  <form id="search"><input id="q" placeholder="search messages" autocomplete="off"><button>go</button></form>
  <div id="lists"><div id="results"></div><h4>threads</h4><div id="threads"></div></div>
 </div>
 <div id="center">
  <div id="messages"></div>
  <form id="compose">
   <input id="to" placeholder="to (handles, comma separated)" size="24">
   <select id="kind"><option value="">kind</option></select>
   <select id="verdict"><option value="">verdict</option><option>agree</option><option>disagree</option><option>info</option><option>choice</option></select>
   <label><input type="checkbox" id="inthread" checked> in this thread</label>
   <span id="replying"></span><button type="button" id="cancel" hidden>cancel reply</button>
   <textarea id="body" placeholder="message as the owner"></textarea>
   <button>send</button>
  </form>
 </div>
</div>
<script>
"use strict";
var KINDS = __KINDS__;
var T = location.hash.slice(1);
var $ = function (id) { return document.getElementById(id); };
var cur = { threadId: null, ids: {} };
var replyTo = null;
var threads = [];

function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) { e.className = cls; }
  if (text !== undefined && text !== null) { e.appendChild(document.createTextNode(String(text))); }
  return e;
}
function clear(e) { while (e.firstChild) { e.removeChild(e.firstChild); } }
function api(path, body) {
  var opts = { headers: { Authorization: 'Bearer ' + T } };
  if (body) { opts.method = 'POST'; opts.body = JSON.stringify(body); }
  return fetch(path, opts).then(function (r) {
    return r.json().then(function (j) {
      if (!r.ok) { throw new Error(j.error ? j.error.code + ': ' + j.error.message : 'http ' + r.status); }
      return j;
    });
  });
}
function fail(e) { var n = el('div', 'meta', 'error: ' + e.message); $('results').prepend(n); setTimeout(function () { n.remove(); }, 6000); }
function when(ms) { return new Date(ms).toLocaleTimeString(); }

KINDS.forEach(function (k) { var o = el('option', null, k); o.value = k; $('kind').appendChild(o); });

function renderPresence(s) {
  var box = $('presence'); clear(box);
  s.peers.forEach(function (p) {
    box.appendChild(el('span', 'peer ' + p.presence, p.handle + ' ' + p.presence + (p.unread ? ' (' + p.unread + ' unread)' : '')));
  });
}
function loadPresence() { api('/api/status').then(renderPresence).catch(fail); }

function renderThreads() {
  var box = $('threads'); clear(box);
  threads.forEach(function (t) {
    var r = el('div', 'row' + (t.threadId === cur.threadId ? ' sel' : ''));
    r.appendChild(el('div', null, 't' + t.threadId + ' ' + t.first));
    r.appendChild(el('div', 'meta', t.participants.join(', ') + ' | ' + t.messages + ' msgs | ' + when(t.lastAt)));
    r.onclick = function () { openThread(t.threadId); };
    box.appendChild(r);
  });
}
function loadThreads() {
  api('/api/threads?limit=50').then(function (l) { threads = l; renderThreads(); if (cur.threadId === null && l.length) { openThread(l[0].threadId); } }).catch(fail);
}

function addMessage(m, hit) {
  if (cur.ids[m.id]) { return; }
  cur.ids[m.id] = true;
  var d = el('div', 'msg' + (hit ? ' hit' : ''));
  var h = el('div', 'head');
  h.appendChild(el('span', 'who', m.sender));
  if (m.kind) { h.appendChild(el('span', 'kind', m.kind)); }
  if (m.verdict) { h.appendChild(el('span', null, m.verdict)); }
  h.appendChild(el('span', null, 'm' + m.id + ' seq ' + m.seq + ' ' + when(m.createdAt)));
  var rb = el('button', null, 'reply');
  rb.type = 'button';
  rb.onclick = function () { replyTo = m.id; $('replying').textContent = 'replying to m' + m.id; $('cancel').hidden = false; $('body').focus(); };
  h.appendChild(rb);
  d.appendChild(h);
  d.appendChild(el('pre', null, m.body !== undefined ? m.body : m.firstLine));
  $('messages').appendChild(d);
  return d;
}
function openThread(id, around) {
  var url = '/api/thread?threadId=' + id + '&full=1' + (around !== undefined ? '&around=' + around + '&radius=10' : '');
  api(url).then(function (r) {
    cur = { threadId: id, ids: {} };
    clear($('messages'));
    if (r.omitted) { $('messages').appendChild(el('div', 'meta', r.omitted + ' older messages omitted')); }
    var target = null;
    r.messages.forEach(function (m) { var d = addMessage(m, m.seq === around); if (m.seq === around) { target = d; } });
    if (target) { target.scrollIntoView({ block: 'center' }); } else { $('messages').scrollTop = $('messages').scrollHeight; }
    renderThreads();
  }).catch(fail);
}

function onLive(m) {
  var i = threads.findIndex(function (t) { return t.threadId === m.threadId; });
  if (i < 0) { loadThreads(); } else {
    var t = threads.splice(i, 1)[0];
    if (m.seq > t.latestSeq) { t.messages += 1; t.latestSeq = m.seq; t.lastAt = m.createdAt; }
    if (t.participants.indexOf(m.sender) < 0) { t.participants.push(m.sender); }
    threads.unshift(t); renderThreads();
  }
  if (m.threadId === cur.threadId) {
    var box = $('messages');
    var stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
    addMessage(m, false);
    if (stick) { box.scrollTop = box.scrollHeight; }
  }
}

$('search').onsubmit = function (ev) {
  ev.preventDefault();
  var q = $('q').value.trim(), box = $('results'); clear(box);
  if (!q) { return; }
  api('/api/search?q=' + encodeURIComponent(q) + '&limit=20').then(function (r) {
    box.appendChild(el('h4', null, r.hits.length + ' hits'));
    r.hits.forEach(function (h) {
      var row = el('div', 'row');
      row.appendChild(el('div', null, h.snippet));
      row.appendChild(el('div', 'meta', 't' + h.threadId + ' seq ' + h.seq + ' ' + h.sender + (h.kind ? ' [' + h.kind + ']' : '') + ' ' + when(h.createdAt)));
      row.onclick = function () { openThread(h.threadId, h.seq); };
      box.appendChild(row);
    });
  }).catch(fail);
};
$('cancel').onclick = function () { replyTo = null; $('replying').textContent = ''; $('cancel').hidden = true; };
$('compose').onsubmit = function (ev) {
  ev.preventDefault();
  var body = $('body').value;
  if (!body.trim()) { return; }
  var p;
  if (replyTo !== null) {
    var r = { messageId: replyTo, body: body };
    if ($('verdict').value) { r.verdict = $('verdict').value; }
    p = api('/api/reply', r);
  } else {
    var to = $('to').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var s = { to: to, body: body };
    if ($('kind').value) { s.kind = $('kind').value; }
    if ($('inthread').checked && cur.threadId !== null) { s.threadId = cur.threadId; }
    p = api('/api/send', s);
  }
  p.then(function () { $('body').value = ''; $('cancel').onclick(); }).catch(fail);
};

loadPresence(); setInterval(loadPresence, 10000);
loadThreads();
var es = new EventSource('/api/stream?t=' + encodeURIComponent(T));
es.addEventListener('message', function (e) { onLive(JSON.parse(e.data)); });
</script></body></html>
`;

const PAGE = PAGE_TEMPLATE.replace('__KINDS__', JSON.stringify(MESSAGE_KINDS));
