/* murmur dashboard. Plain ES2020, one IIFE, no build step.
   Sections: util, icons, state, api, format, body, render (people, list, thread),
   layers (palette, composer, shortcuts), live, boot.
   Security: agent text only ever reaches the DOM through textContent / text nodes. */
(() => {
  'use strict';

  /* ---------- theme (runs before first paint; this script is in <head>) ---------- */
  const root = document.documentElement;
  const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
  let storedTheme = null;
  try { storedTheme = localStorage.getItem('murmur-theme'); } catch (_) { /* private mode */ }
  root.dataset.theme = storedTheme || (mqDark.matches ? 'dark' : 'light');

  /* ---------- util ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const NF = new Intl.NumberFormat('en');
  const fmtN = (n) => NF.format(n);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const KINDS = ['decision', 'pivot', 'action', 'question', 'answer', 'status', 'blocker', 'fyi'];
  const VERDICTS = ['agree', 'disagree', 'info', 'choice'];
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const MOD = isMac ? 'Cmd' : 'Ctrl';

  /** Element builder. attrs: class, text, onX handlers, style (CSSOM), everything else is an attribute. */
  function h(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'style') Object.assign(node.style, v);
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    add(node, kids);
    return node;
  }
  function add(node, kids) {
    for (const k of kids) {
      if (k == null || k === false) continue;
      if (Array.isArray(k)) add(node, k);
      else node.append(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
    }
  }
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const typing = (t) => !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'));

  /* ---------- icons (inline SVG built from path data) ---------- */
  const ICONS = {
    search: 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM21 21l-4.3-4.3',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
    moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
    plus: 'M12 5v14M5 12h14',
    menu: 'M4 6h16M4 12h16M4 18h16',
    x: 'M18 6 6 18M6 6l12 12',
    left: 'M15 18l-6-6 6-6',
    right: 'M9 18l6-6-6-6',
    down: 'M6 9l6 6 6-6',
    clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
    arrow: 'M5 12h14M13 6l6 6-6 6',
    check: 'M20 6 9 17l-5-5',
    check2: 'M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16',
    reply: 'M9 17l-5-5 5-5M4 12h12a4 4 0 0 1 4 4v2',
    copy: 'M8 8h12v12H8zM16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3',
    inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13l3.5 7v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z',
    message: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
    users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
    alert: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
    keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
    offline: 'M2 8.8a15 15 0 0 1 4-2.7M22 8.8a15 15 0 0 0-10-3.8M5 12.9a10 10 0 0 1 5-2.6M19 12.9a10 10 0 0 0-2.4-2M8.5 16.4a5 5 0 0 1 7 0M12 20h.01M2 2l20 20',
    down2: 'M12 5v14M19 12l-7 7-7-7',
    trash: 'M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6',
    userplus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM19 8v6M22 11h-6',
    sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
    send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
    broom: 'M19 3 11 11M14 8l2 2M3 21l4-9 5 5-9 4zM7 12l5 5',
  };
  const SVGNS = 'http://www.w3.org/2000/svg';
  function icon(name, cls) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.75');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'i' + (cls ? ' ' + cls : ''));
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', ICONS[name]);
    s.append(p);
    return s;
  }
  function hydrateIcons(scope) {
    scope.querySelectorAll('[data-icon]').forEach((n) => { n.replaceChildren(icon(n.dataset.icon)); n.removeAttribute('data-icon'); });
  }

  /* ---------- state ---------- */
  // The token leaves the address bar (and so browser history) at once; the tab keeps it for reloads.
  const token = (() => {
    const fromHash = location.hash.slice(1);
    if (fromHash) {
      try { sessionStorage.setItem('murmur-token', fromHash); } catch (_) { /* private mode: reloads will ask for a new link */ }
      history.replaceState(null, '', location.pathname + location.search);
      return fromHash;
    }
    try { return sessionStorage.getItem('murmur-token') || ''; } catch (_) { return ''; }
  })();
  const state = {
    peers: [], peerMap: new Map(), owner: null, skew: 0, peerQ: '', offlineOpen: false,
    threads: [], hasMore: false, index: new Map(),
    inbox: null, groups: [],
    view: 'waiting', person: null, kinds: new Set(),
    sel: null, thread: null, pane: 'list',
    loading: { peers: true, list: true }, offline: false,
    stale: false, openReply: null, loadSeq: 0, themeDark: false,
  };
  const el = {};
  let es = null;
  let retryTimer = null;

  /* ---------- api ---------- */
  class ApiError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  }
  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch(path, {
        method: opts.method || 'GET',
        headers: Object.assign({ Authorization: 'Bearer ' + token }, opts.body ? { 'Content-Type': 'application/json' } : {}),
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        cache: 'no-store',
      });
    } catch (_) {
      setConn('offline');
      throw new ApiError(0, 'network', 'Cannot reach the dashboard server.');
    }
    if (res.status === 401) { showExpired(); throw new ApiError(401, 'unauthorized', 'This link expired.'); }
    let data = null;
    try { data = await res.json(); } catch (_) { /* empty body */ }
    if (!res.ok) {
      const e = data && data.error;
      throw new ApiError(res.status, (e && e.code) || 'error', (e && e.message) || 'Request failed (' + res.status + ').');
    }
    return data;
  }
  function showExpired() {
    el.expired.hidden = false;
    if (es) es.close();
  }

  /* ---------- format ---------- */
  const RTF = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const DATE_SHORT = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });
  const DATE_FULL = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' });
  const now = () => Date.now() + state.skew;
  function rel(ts, withSec) {
    const d = Math.max(0, (now() - ts) / 1000);
    if (d < 60) return withSec ? Math.floor(d) + 's' : (d < 45 ? 'now' : '1m');
    const m = Math.floor(d / 60);
    if (m < 60) return m + 'm';
    const hr = Math.floor(m / 60);
    if (hr < 24) return hr + 'h';
    const days = Math.floor(hr / 24);
    if (days < 2) return RTF.format(-1, 'day');
    if (days <= 6) return days + 'd';
    return DATE_SHORT.format(ts);
  }
  function timeEl(ts, cls, withSec) {
    return h('time', { class: 'rt ' + (cls || ''), 'data-t': ts, 'data-s': withSec ? 1 : null, title: DATE_FULL.format(ts), datetime: new Date(ts).toISOString(), text: rel(ts, withSec) });
  }
  function refreshTimes() {
    document.querySelectorAll('[data-t]').forEach((n) => { n.textContent = rel(Number(n.dataset.t), n.dataset.s === '1'); });
  }
  const peerOf = (handle) => state.peerMap.get(handle);
  function nameOf(handle) {
    const p = peerOf(handle);
    if (p && p.isOwner) return 'You';
    return (p && p.display) || handle;
  }
  function initials(handle) {
    const p = peerOf(handle);
    const words = String((p && p.display) || handle).split(/[^A-Za-z0-9]+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return (words[0] || '?').slice(0, 2).toUpperCase();
  }
  function avatar(handle, size, presence) {
    const p = peerOf(handle);
    const you = p && p.isOwner;
    return h('span', { class: 'av' + (size ? ' ' + size : '') + (you ? ' you' : ''), 'aria-hidden': 'true' },
      you ? 'Me' : initials(handle),
      presence ? h('i', { class: 'pd ' + presence }) : null);
  }
  function stack(handles, max) {
    const owner = state.owner;
    const sorted = handles.filter((x) => x !== owner).concat(handles.filter((x) => x === owner));
    return h('span', { class: 'stack' },
      sorted.slice(0, max).map((x) => avatar(x)),
      sorted.length > max ? h('span', { class: 'more num', 'aria-hidden': 'true', text: '+' + (sorted.length - max) }) : null,
      h('span', { class: 'sr-only', text: 'With ' + sorted.map(nameOf).join(', ') }));
  }
  const plural = (n, one, many) => fmtN(n) + ' ' + (n === 1 ? one : many);
  function copyText(text, label) {
    const done = () => toast('Copied ' + (label || text));
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => toast('Copy failed', 'err'));
    else {
      const ta = h('textarea', { 'aria-hidden': 'true' }); ta.value = text; document.body.append(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (_) { toast('Copy failed', 'err'); }
      ta.remove();
    }
  }
  function toast(msg, kind) {
    const t = h('div', { class: 'toast' + (kind === 'err' ? ' err' : '') }, kind === 'err' ? icon('alert', 's') : icon('check', 's'), h('span', { text: msg }));
    el.toasts.append(t);
    while (el.toasts.children.length > 2) el.toasts.firstChild.remove();
    setTimeout(() => t.remove(), kind === 'err' ? 7000 : 3500);
  }
  function announce(msg) { el.live.textContent = ''; setTimeout(() => { el.live.textContent = msg; }, 30); }

  /* ---------- body formatter (text only, never HTML) ---------- */
  const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|((?<![\w/.~-])(?:~|\.{1,2})?\/[\w.@+~-]+(?:\/[\w.@+~-]*)*|(?<![\w/.@-])[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z]\w{0,7})|(?<!\w)([mt]\d{1,9})(?!\w)/g;
  function inline(text) {
    const out = [];
    let last = 0;
    INLINE.lastIndex = 0;
    let m;
    while ((m = INLINE.exec(text))) {
      let tok = m[0];
      if (m[3]) { // paths: do not swallow trailing punctuation
        const trimmed = tok.replace(/[.,;:)]+$/, '');
        if (trimmed.length !== tok.length) { INLINE.lastIndex -= tok.length - trimmed.length; tok = trimmed; }
        if (tok.length < 2) continue;
      }
      if (m.index > last) out.push(text.slice(last, m.index));
      if (m[1]) out.push(h('code', { text: tok.slice(1, -1) }));
      else if (m[2]) out.push(h('strong', { text: tok.slice(2, -2) }));
      else if (m[3]) out.push(h('code', { class: 'path', text: tok }));
      else if (tok[0] === 'm') out.push(h('button', { type: 'button', class: 'ref', title: 'Jump to ' + tok, onclick: () => scrollToMsg(Number(tok.slice(1)), true), text: tok }));
      else out.push(h('button', { type: 'button', class: 'ref', title: 'Open thread ' + tok, onclick: () => openThread(Number(tok.slice(1))), text: tok }));
      last = m.index + tok.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }
  function renderBody(text) {
    const box = h('div', { class: 'prose' });
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    let para = [];
    let list = null;
    const flush = () => { if (para.length) { box.append(h('p', null, inline(para.join('\n')))); para = []; } };
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (/^\s*```/.test(ln)) {
        flush(); list = null;
        const code = [];
        for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
        box.append(h('pre', null, h('code', { text: code.join('\n') })));
        continue;
      }
      if (!ln.trim()) { flush(); list = null; continue; }
      const li = /^\s*([-*\u2022]|\d+[.)])\s+(.*)$/.exec(ln);
      if (li) {
        flush();
        const ordered = /\d/.test(li[1]);
        if (!list || list.ordered !== ordered) { list = { ordered, el: h(ordered ? 'ol' : 'ul') }; box.append(list.el); }
        list.el.append(h('li', null, inline(li[2])));
        continue;
      }
      const hd = /^#{1,4}\s+(.*)$/.exec(ln);
      if (hd) { flush(); list = null; box.append(h('p', { class: 'hd' }, inline(hd[1]))); continue; }
      if (list && /^\s+\S/.test(ln)) { list.el.lastChild.append('\n', ...inline(ln.trim())); continue; }
      list = null;
      para.push(ln);
    }
    flush();
    return box;
  }
  let bodySeq = 0;
  function bodyBlock(text) {
    const prose = renderBody(text);
    if (text.length <= 900) return h('div', { class: 'body-wrap' }, prose);
    const id = 'body-' + (++bodySeq);
    prose.id = id;
    const wrap = h('div', { class: 'body-wrap collapsed' }, prose);
    const btn = h('button', { type: 'button', class: 'toggle-more', 'aria-expanded': 'false', 'aria-controls': id }, h('span', { text: 'Show more' }), icon('down', 'xs'));
    btn.addEventListener('click', () => {
      const open = wrap.classList.toggle('collapsed') === false;
      btn.setAttribute('aria-expanded', String(open));
      btn.firstChild.textContent = open ? 'Show less' : 'Show more';
    });
    wrap.append(btn);
    return wrap;
  }

  /* ---------- empty / skeleton ---------- */
  function empty(ic, title, line, action) {
    return h('div', { class: 'empty fade-in' },
      h('span', { class: 'empty-ic' }, icon(ic, 'l')),
      h('p', { class: 'empty-t', text: title }),
      line ? h('p', { class: 'empty-l', text: line }) : null,
      action ? h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: action.run, text: action.label }) : null);
  }
  const sk = (w, hgt, extra) => h('div', { class: 'sk', style: Object.assign({ height: hgt, width: w }, extra || {}) });
  const skRow = () => h('div', { class: 'sk-row' }, sk('70%', '14px'), sk('45%', '12px'));
  const skPeer = () => h('div', { class: 'sk-peer' }, sk('28px', '28px', { borderRadius: '50%' }), sk('60%', '12px'));
  const skCard = () => h('div', { class: 'sk-card' }, sk('30%', '14px'), sk('90%', '12px'), sk('75%', '12px'), sk('40%', '12px'));

  /* ---------- connection pill ---------- */
  function setConn(s) {
    const labels = { live: 'Live', retry: 'Reconnecting', offline: 'Offline', connecting: 'Connecting' };
    el.conn.dataset.state = s;
    el.connText.textContent = labels[s] || s;
  }

  /* ---------- data loading ---------- */
  async function loadStatus() {
    const s = await api('/api/status');
    state.skew = s.now - Date.now();
    state.peers = s.peers;
    state.peerMap = new Map(s.peers.map((p) => [p.handle, p]));
    const owner = s.peers.find((p) => p.isOwner);
    state.owner = owner ? owner.handle : null;
    state.loading.peers = false;
    renderPeers();
  }
  async function loadInbox() {
    state.inbox = await api('/api/inbox');
    renderPeers();
    renderList();
    if (state.thread) paintHead();
  }
  async function loadGroups() {
    state.groups = await api('/api/groups');
    renderPeers();
  }
  const cmpOlder = (a, b) => a.lastAt < b.lastAt || (a.lastAt === b.lastAt && a.threadId < b.threadId);
  const PAGE = 30;
  async function loadThreads() {
    const fp = await api('/api/threads?limit=' + PAGE);
    let tail = [];
    let more = fp.length === PAGE;
    if (fp.length === PAGE) {
      const last = fp[fp.length - 1];
      // A thread that moved up into the fresh first page must not stay in the tail too.
      const fresh = new Set(fp.map((t) => t.threadId));
      tail = state.threads.filter((t) => !fresh.has(t.threadId) && cmpOlder(t, last));
      if (tail.length) more = state.hasMore;
    }
    state.threads = fp.concat(tail);
    state.hasMore = more;
    state.threads.forEach((t) => state.index.set(t.threadId, t));
    state.loading.list = false;
    state.offline = false;
    renderList();
  }
  async function loadOlder() {
    const last = state.threads[state.threads.length - 1];
    if (!last) return;
    const btn = $('button', el.listMore);
    if (btn) { btn.disabled = true; btn.textContent = 'Loading...'; }
    try {
      const page = await api('/api/threads?limit=' + PAGE + '&beforeAt=' + last.lastAt + '&beforeId=' + last.threadId);
      const seen = new Set(state.threads.map((t) => t.threadId));
      for (const t of page) if (!seen.has(t.threadId)) { state.threads.push(t); state.index.set(t.threadId, t); }
      state.hasMore = page.length === PAGE;
    } catch (e) { toast(e.message, 'err'); }
    renderList();
  }
  async function reloadAll() {
    const results = await Promise.allSettled([loadStatus(), loadThreads(), loadInbox(), loadGroups()]);
    const failed = results.find((r) => r.status === 'rejected');
    if (failed && failed.reason.status !== 401) {
      state.offline = true; state.loading.list = false; state.loading.peers = false;
      renderList(); renderPeers();
    }
  }
  const refreshSoon = debounce(() => { Promise.allSettled([loadStatus(), loadThreads(), loadInbox(), loadGroups()]); }, 500);

  /* ---------- people sidebar ---------- */
  const PRES_WORD = { busy: 'busy', idle: 'idle', online: 'online', offline: 'offline', 'presumed-offline': 'presumed offline' };
  const PRES_ORDER = { busy: 0, idle: 1, online: 2, 'presumed-offline': 3, offline: 4 };
  const isLive = (p) => p.presence === 'busy' || p.presence === 'idle' || p.presence === 'online';
  function peerSince(p) {
    if (p.presence === 'busy' && p.busySince) return p.busySince;
    if (p.presence === 'idle' && p.idleSince) return p.idleSince;
    if (p.lastActivityAgeMs != null) return now() - p.lastActivityAgeMs;
    return null;
  }
  function peerRow(p) {
    const you = p.isOwner;
    const unread = you && state.inbox ? state.inbox.unreadTotal : p.unread;
    const since = peerSince(p);
    const full = you ? 'You (' + p.handle + ')' : (p.display ? p.display + ' (' + p.handle + ')' : p.handle);
    const sub = you ? h('span', { class: 'peer-sub', text: 'Owner' }) : h('span', { class: 'peer-sub' },
      p.client ? p.client + ' \u00b7 ' : '',
      PRES_WORD[p.presence] || p.presence,
      since != null ? [' ', timeEl(since, '', true)] : null);
    const tip = you ? plural(unread, 'message', 'messages') + ' waiting on you' : plural(unread, 'message', 'messages') + ' they have not answered';
    return h('button', { type: 'button', class: 'peer' + (isLive(p) ? '' : ' off') + (!you && state.person === p.handle ? ' on' : ''), title: full, 'data-handle': p.handle, 'aria-haspopup': you ? null : 'dialog', onclick: () => (you ? goWaiting() : openPeerPanel(p.handle)) },
      avatar(p.handle, '', p.presence),
      h('span', { class: 'peer-text' }, h('span', { class: 'peer-name', text: you ? 'You' : (p.display || p.handle) }), sub),
      unread > 0 ? h('span', { class: 'count num' + (you ? ' you' : ''), title: tip, text: fmtN(unread) }, h('span', { class: 'sr-only', text: you ? ' waiting on you' : ' unanswered' })) : null);
  }
  function groupRow(g) {
    const n = g.members.length;
    return h('button', { type: 'button', class: 'peer grp', title: g.name + ' (' + plural(n, 'member', 'members') + ')', 'data-group': g.name, 'aria-haspopup': 'dialog', onclick: () => openGroupPanel(g.name) },
      h('span', { class: 'av gi', 'aria-hidden': 'true' }, icon('users', 's')),
      h('span', { class: 'peer-text' }, h('span', { class: 'peer-name', text: g.name }), h('span', { class: 'peer-sub num', text: plural(n, 'member', 'members') })),
      h('span', { class: 'stack mini', 'aria-hidden': 'true' }, g.members.slice(0, 3).map((x) => avatar(x))));
  }
  function renderPeers() {
    const host = el.people;
    if (state.loading.peers) { host.replaceChildren(skPeer(), skPeer(), skPeer(), skPeer(), skPeer()); return; }
    const q = state.peerQ.trim().toLowerCase();
    const match = (p) => !q || (p.handle + ' ' + (p.display || '') + ' ' + (p.role || '') + ' ' + (p.client || '')).toLowerCase().includes(q);
    const ps = state.peers.filter(match);
    const gs = state.groups.filter((g) => !q || g.name.toLowerCase().includes(q));
    const byActivity = (a, b) => (a.lastActivityAgeMs ?? Infinity) - (b.lastActivityAgeMs ?? Infinity) || a.handle.localeCompare(b.handle);
    const owner = ps.find((p) => p.isOwner);
    const rest = ps.filter((p) => !p.isOwner);
    const working = rest.filter((p) => p.presence === 'busy').sort(byActivity);
    const waiting = rest.filter((p) => p.presence === 'idle' || p.presence === 'online').sort(byActivity);
    const off = rest.filter((p) => !isLive(p)).sort(byActivity);
    const group = (label, list) => (list.length ? h('div', { class: 'group', role: 'group', 'aria-label': label },
      h('div', { class: 'group-label' }, label, h('span', { class: 'num', text: fmtN(list.length) })), list.map(peerRow)) : null);
    const offOpen = state.offlineOpen || (q && off.length > 0);
    const parts = [
      owner ? h('div', { class: 'group', role: 'group', 'aria-label': 'You' }, peerRow(owner)) : null,
      group('Working', working),
      group('Waiting', waiting),
      h('div', { class: 'group', role: 'group', 'aria-label': 'Groups' },
        h('div', { class: 'group-label' }, 'Groups', h('span', { class: 'num', text: fmtN(gs.length) }),
          h('button', { type: 'button', class: 'mini-btn', id: 'new-group-btn', 'aria-label': 'New group', title: 'New group', 'aria-haspopup': 'dialog', onclick: () => openGroupPanel(null) }, icon('plus', 'xs'))),
        gs.length ? gs.map(groupRow) : h('p', { class: 'group-empty', text: q ? 'No group matches.' : 'No groups yet. Make one to message several people at once.' })),
      off.length ? h('div', { class: 'group' },
        h('div', { class: 'disclose-row' },
          h('button', { type: 'button', class: 'disclose', 'aria-expanded': String(!!offOpen), 'aria-controls': 'offline-list', onclick: () => { state.offlineOpen = !state.offlineOpen; renderPeers(); } },
            icon('right', 'xs'), 'Offline (' + fmtN(off.length) + ')'),
          h('button', { type: 'button', class: 'text-btn', id: 'cleanup-btn', title: 'Remove peers nothing refers to', onclick: cleanUp, text: 'Clean up' })),
        h('div', { id: 'offline-list', class: 'fade-in', hidden: !offOpen }, offOpen ? off.map(peerRow) : null)) : null,
      !ps.length && !gs.length ? h('p', { class: 'empty-l', style: { padding: '24px 10px', textAlign: 'center', margin: '0 auto' }, text: state.peerQ.trim() ? 'Nobody matches "' + state.peerQ.trim() + '".' : 'No one to show yet.' }) : null,
    ];
    const ae = document.activeElement;
    const keep = ae && host.contains(ae) ? (ae.dataset.handle ? 'h:' + ae.dataset.handle : ae.dataset.group ? 'g:' + ae.dataset.group : ae.id || (ae.classList.contains('disclose') ? '__d' : null)) : null;
    host.replaceChildren(...parts.filter(Boolean));
    if (keep) {
      const t = keep === '__d' ? $('.disclose', host) : keep.startsWith('h:') ? host.querySelector('[data-handle="' + CSS.escape(keep.slice(2)) + '"]') : keep.startsWith('g:') ? host.querySelector('[data-group="' + CSS.escape(keep.slice(2)) + '"]') : document.getElementById(keep);
      if (t) t.focus({ preventScroll: true });
    }
    const live = state.peers.filter(isLive).length;
    const busy = state.peers.filter((p) => p.presence === 'busy').length;
    el.sideFoot.replaceChildren(
      h('span', null, h('b', { class: 'num', text: fmtN(live) }), ' live'),
      h('span', null, h('b', { class: 'num', text: fmtN(busy) }), ' working'),
      h('button', { type: 'button', title: 'Keyboard shortcuts', onclick: openKeys }, icon('keyboard', 'xs'), h('span', { text: 'Shortcuts' })));
  }
  function goWaiting() {
    state.person = null; state.kinds.clear();
    setView('waiting'); renderPeers();
    if (mqNarrow.matches) closeNav();
  }
  function setPerson(handle) {
    state.person = handle;
    renderPeers(); renderList();
    if (handle && state.view === 'waiting') setView('all');
    if (mqNarrow.matches) closeNav();
  }
  async function cleanUp() {
    const ok = await confirmDialog({ title: 'Clean up offline peers?', text: 'Remove peers nothing refers to: no session, message, delivery or group. Everyone else stays.', confirmLabel: 'Remove' });
    if (!ok) return;
    try {
      const gone = await api('/api/prune', { method: 'POST', body: {} });
      const list = Array.isArray(gone) ? gone : (gone && gone.removed) || [];
      const n = list.length;
      toast(n ? 'Removed ' + plural(n, 'stale peer', 'stale peers') : 'Nothing to clean up');
      loadStatus();
    } catch (e) { toast(e.message, 'err'); }
  }

  /* ---------- thread list ---------- */
  function waitingRows() {
    if (!state.inbox) return [];
    return state.inbox.threads.map((t) => {
      const known = state.index.get(t.threadId);
      const msgs = t.messages || [];
      const last = msgs.reduce((a, m) => Math.max(a, m.createdAt), 0);
      const senders = [...new Set(msgs.map((m) => m.sender))];
      const oldest = msgs.slice().sort((a, b) => a.seq - b.seq)[0];
      return {
        id: t.threadId,
        subject: known ? known.first : (oldest ? oldest.firstLine : ''),
        participants: known ? known.participants : senders,
        count: known ? known.messages : msgs.length,
        lastAt: known ? Math.max(known.lastAt, last) : last,
        kinds: known ? known.kinds : [...new Set(msgs.map((m) => m.kind).filter(Boolean))],
        pending: t.unread,
      };
    }).sort((a, b) => b.lastAt - a.lastAt);
  }
  const allRows = () => state.threads.map((t) => ({ id: t.threadId, subject: t.first, participants: t.participants, count: t.messages, lastAt: t.lastAt, kinds: t.kinds, pending: t.pending }));
  function baseRows() {
    const rows = state.view === 'waiting' ? waitingRows() : allRows();
    return state.person ? rows.filter((r) => r.participants.includes(state.person)) : rows;
  }
  function currentRows() {
    const rows = baseRows();
    return state.kinds.size ? rows.filter((r) => r.kinds.some((k) => state.kinds.has(k))) : rows;
  }
  function rowEl(r, tabbable) {
    const sel = r.id === state.sel;
    const shown = r.kinds.slice(0, 2);
    return h('div', { class: 'row' + (r.pending ? ' pend' : ''), role: 'option', id: 'row-' + r.id, tabindex: tabbable ? '0' : '-1', 'aria-selected': String(sel), 'data-id': r.id, onclick: () => openThread(r.id), onmouseenter: () => showRowAct(r.id), onfocus: () => showRowAct(r.id) },
      h('div', { class: 'row-top' }, h('span', { class: 'row-subject', title: r.subject, text: r.subject || '(no subject)' }), timeEl(r.lastAt, 'row-time')),
      h('div', { class: 'row-bot' }, stack(r.participants, 3), h('span', { class: 'num', text: plural(r.count, 'message', 'messages') }),
        h('span', { class: 'tags' },
          r.pending ? h('span', { class: 'badge ink num', title: plural(r.pending, 'message', 'messages') + ' waiting on you', text: fmtN(r.pending) + ' waiting' }) : null,
          shown.map((k) => h('span', { class: 'badge k-' + k, text: k })),
          r.kinds.length > 2 ? h('span', { class: 'badge num', text: '+' + (r.kinds.length - 2) }) : null)));
  }
  function renderSeg() {
    const n = state.inbox ? state.inbox.unreadTotal : 0;
    el.segWaitingN.textContent = n ? fmtN(n) : '';
    el.segWaiting.title = plural(n, 'message', 'messages') + ' waiting on you';
    el.segWaiting.setAttribute('aria-pressed', String(state.view === 'waiting'));
    el.segAll.setAttribute('aria-pressed', String(state.view === 'all'));
    el.title.textContent = state.view === 'waiting' ? 'Waiting on you' : 'All threads';
  }
  function renderChips() {
    const rows = baseRows();
    const present = KINDS.filter((k) => rows.some((r) => r.kinds.includes(k)));
    const parts = [];
    if (state.person) {
      parts.push(h('button', { type: 'button', class: 'chip on', 'aria-label': 'Clear filter, with ' + nameOf(state.person), onclick: () => setPerson(null) }, 'With ' + nameOf(state.person), icon('x', 'xs')));
    }
    for (const k of present) {
      parts.push(h('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.kinds.has(k)), onclick: () => { if (state.kinds.has(k)) state.kinds.delete(k); else state.kinds.add(k); renderList(); } }, k));
    }
    el.chips.replaceChildren(...parts);
  }
  /* One floating "Mark done" per list, parked over the hovered or focused waiting row. It sits outside the
     listbox so options stay free of nested controls; Tab from a focused row lands on it. */
  function showRowAct(id) {
    const row = $('[data-id="' + id + '"]', el.list);
    const entry = state.inbox && state.inbox.threads.find((t) => t.threadId === id);
    if (state.view !== 'waiting' || !row || !entry) { hideRowAct(true); return; }
    clearTimeout(rowActTimer);
    el.list.querySelectorAll('.has-act').forEach((r) => r.classList.remove('has-act'));
    row.classList.add('has-act');
    el.rowAct.dataset.id = id;
    el.rowAct.setAttribute('aria-label', 'Mark done, thread t' + id);
    el.rowAct.style.top = row.offsetTop + 6 + 'px';
    el.rowAct.hidden = false;
  }
  let rowActTimer = 0;
  // force: the rows are about to move, so a hovered or focused button would end up over another thread.
  function hideRowAct(now, force) {
    clearTimeout(rowActTimer);
    const go = () => { if (force || (!el.rowAct.contains(document.activeElement) && !el.rowAct.matches(':hover'))) { el.rowAct.hidden = true; delete el.rowAct.dataset.id; el.list.querySelectorAll('.has-act').forEach((r) => r.classList.remove('has-act')); } };
    if (now) go(); else rowActTimer = setTimeout(go, 120);
  }
  function renderList() {
    hideRowAct(true, true);
    renderSeg();
    const host = el.list;
    const box = el.listState;
    const ae = document.activeElement;
    const focusedId = ae && host.contains(ae) ? ae.dataset.id : null;
    el.listMore.replaceChildren();
    if (state.offline) {
      host.replaceChildren(); host.hidden = true; el.chips.replaceChildren();
      box.replaceChildren(empty('offline', 'The broker is offline', 'The dashboard lost the message bus. If murmur dashboard stopped, run it again and open its new link.', { label: 'Try again', run: () => reloadAll() }));
      return;
    }
    if (state.loading.list || (state.view === 'waiting' && !state.inbox)) {
      host.replaceChildren(); host.hidden = true; el.chips.replaceChildren();
      box.replaceChildren(skRow(), skRow(), skRow(), skRow(), skRow(), skRow());
      return;
    }
    renderChips();
    const rows = currentRows();
    if (!rows.length) {
      host.replaceChildren(); host.hidden = true;
      const filtered = state.person || state.kinds.size;
      if (state.view === 'waiting' && !filtered) box.replaceChildren(empty('inbox', 'Nothing is waiting on you', 'Questions and replies addressed to you will show up here.', { label: 'Browse all threads', run: () => setView('all') }));
      else box.replaceChildren(empty('message', 'No threads here', filtered ? 'Nothing matches the current filters.' : 'Threads appear once agents start talking.', filtered ? { label: 'Clear filters', run: () => { state.person = null; state.kinds.clear(); renderPeers(); renderList(); } } : null));
    } else {
      box.replaceChildren(); host.hidden = false;
      const tabId = rows.some((r) => r.id === state.sel) ? state.sel : rows[0].id;
      host.replaceChildren(...rows.map((r) => rowEl(r, r.id === tabId)));
      if (focusedId) { const f = $('[data-id="' + focusedId + '"]', host); if (f) f.focus({ preventScroll: true }); }
    }
    if (state.view === 'all' && state.hasMore) {
      el.listMore.append(h('button', { type: 'button', class: 'btn btn-outline btn-s more-btn', onclick: loadOlder, text: 'Load older threads' }));
    }
  }
  function setView(v) {
    state.view = v;
    renderList();
    announce(v === 'waiting' ? 'Waiting on you' : 'All threads');
    if (state.pane === 'view') showPane('list');
  }
  function stepThread(dir) {
    const rows = currentRows();
    if (!rows.length) return;
    const i = rows.findIndex((r) => r.id === state.sel);
    const next = rows[Math.min(rows.length - 1, Math.max(0, i < 0 ? (dir > 0 ? 0 : rows.length - 1) : i + dir))];
    openThread(next.id);
    const n = $('[data-id="' + next.id + '"]', el.list);
    if (n) n.scrollIntoView({ block: 'nearest' });
  }
  function listKeys(e) {
    const opt = e.target.closest('[role="option"]');
    if (!opt) return;
    const opts = [...el.list.querySelectorAll('[role="option"]')];
    const i = opts.indexOf(opt);
    let n = null;
    if (e.key === 'ArrowDown') n = opts[Math.min(opts.length - 1, i + 1)];
    else if (e.key === 'ArrowUp') n = opts[Math.max(0, i - 1)];
    else if (e.key === 'Home') n = opts[0];
    else if (e.key === 'End') n = opts[opts.length - 1];
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openThread(Number(opt.dataset.id)); return; }
    if (n) {
      e.preventDefault();
      opts.forEach((o) => o.setAttribute('tabindex', '-1'));
      n.setAttribute('tabindex', '0'); n.focus(); n.scrollIntoView({ block: 'nearest' });
    }
  }

  /* ---------- panes ---------- */
  function showPane(p, push) {
    state.pane = p;
    el.app.dataset.pane = p;
    if (push && mqNarrow.matches) history.pushState({ pane: p }, '');
  }
  function backToList() {
    showPane('list');
    const row = state.sel != null ? $('[data-id="' + state.sel + '"]', el.list) : null;
    if (row) row.focus({ preventScroll: true });
  }

  /* ---------- thread view ---------- */
  function threadParticipants(t) {
    const known = state.index.get(t.id);
    if (known) return known.participants;
    const set = new Set();
    for (const m of t.messages) { set.add(m.sender); (m.deliveries || []).forEach((d) => set.add(d.recipient)); }
    return [...set];
  }
  function threadSubject(t) {
    const known = state.index.get(t.id);
    if (known && known.first) return known.first;
    return t.messages[0] ? t.messages[0].firstLine : 'Thread t' + t.id;
  }
  function threadCount(t) {
    const known = state.index.get(t.id);
    return Math.max(known ? known.messages : 0, t.messages.length + t.omitted);
  }
  function viewSkeleton() {
    el.view.replaceChildren(h('div', { class: 'tv' },
      h('div', { class: 'tv-head' }, h('div', { class: 'tv-head-main' }, sk('55%', '22px'), sk('35%', '14px', { marginTop: '12px' }))),
      h('div', { class: 'tv-scroll' }, h('div', { class: 'tv-col' }, skCard(), skCard(), skCard()))));
  }
  function viewEmpty() {
    el.view.replaceChildren(empty('message', 'No thread selected', 'Pick a thread from the list. Press c to start a new one, or ' + MOD + ' K to search.'));
  }
  async function openThread(id, opts = {}) {
    if (!Number.isFinite(id)) return;
    const first = state.sel !== id;
    state.sel = id;
    closeReply();
    showPane('view', first || !!opts.around);
    el.list.querySelectorAll('[role="option"]').forEach((r) => { const on = Number(r.dataset.id) === id; r.setAttribute('aria-selected', String(on)); r.setAttribute('tabindex', on ? '0' : '-1'); });
    viewSkeleton();
    const seq = ++state.loadSeq;
    try {
      const q = '/api/thread?threadId=' + id + '&full=1' + (opts.around ? '&around=' + opts.around + '&radius=25' : '');
      const data = await api(q);
      if (seq !== state.loadSeq) return;
      const messages = data.messages.slice().sort((a, b) => a.seq - b.seq);
      const omitted = opts.around ? 0 : (data.omitted || 0);
      state.thread = { id, messages, latestSeq: data.latestSeq, omitted, mode: opts.around ? 'around' : 'latest', topSeq: messages.length ? messages[0].seq : 0, hasEarlier: opts.around ? (messages.length > 0 && messages[0].seq > 1) : omitted > 0 };
      renderThread();
      const scroll = $('.tv-scroll', el.view);
      if (opts.hl) {
        const card = $('[data-seq="' + opts.hl + '"]', el.view);
        if (card) { card.classList.add('hit', 'flash'); card.scrollIntoView({ block: 'center' }); }
      } else scroll.scrollTop = scroll.scrollHeight;
    } catch (e) {
      if (seq !== state.loadSeq) return;
      el.view.replaceChildren(empty('alert', 'Could not open this thread', e.message, { label: 'Try again', run: () => openThread(id, opts) }));
    }
  }

  function renderThread() {
    const t = state.thread;
    const parts = threadParticipants(t);
    const col = h('div', { class: 'tv-col', id: 'tv-col' });
    const head = h('div', { class: 'tv-head' },
      h('button', { type: 'button', class: 'icon-btn back-btn', 'aria-label': 'Back to threads', onclick: () => { if (history.state && history.state.pane === 'view') history.back(); else backToList(); } }, icon('left')),
      h('div', { class: 'tv-head-main' },
        h('h2', { text: threadSubject(t) }),
        h('div', { class: 'tv-meta' },
          stack(parts, 6),
          h('span', { class: 'names', text: parts.slice(0, 3).map(nameOf).join(', ') + (parts.length > 3 ? ' +' + (parts.length - 3) : '') }),
          h('span', { class: 'sep', 'aria-hidden': 'true', text: '\u00b7' }),
          h('span', { class: 'num', id: 'tv-count', text: plural(threadCount(t), 'message', 'messages') }),
          h('button', { type: 'button', class: 'idchip', title: 'Copy thread id', 'aria-label': 'Copy thread id t' + t.id, onclick: () => copyText('t' + t.id) }, 't' + t.id),
          h('span', { class: 'wait-slot', id: 'tv-wait' }))),
      h('div', { class: 'tv-actions', id: 'tv-done' }));
    const scroll = h('div', { class: 'tv-scroll' }, col);
    const pill = h('button', { type: 'button', class: 'newpill', id: 'newpill', hidden: true, onclick: () => { scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' }); pill.hidden = true; } }, icon('down2', 's'), 'New messages');
    scroll.addEventListener('scroll', () => { if (nearBottom(scroll)) pill.hidden = true; }, { passive: true });
    el.view.replaceChildren(h('div', { class: 'tv' }, head, h('div', { class: 'tv-body' }, scroll, pill), buildDock(t)));
    paintHead();
    renderCards();
  }
  function renderCards() {
    const t = state.thread;
    const col = $('#tv-col', el.view);
    const kids = [];
    if (t.mode === 'around') {
      kids.push(h('div', { class: 'banner' }, 'Showing messages around your search result.', h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: () => openThread(t.id), text: 'Show latest' })));
    }
    if (t.hasEarlier) {
      const n = t.mode === 'latest' ? t.omitted : 0;
      kids.push(h('button', { type: 'button', class: 'btn btn-outline btn-s earlier', onclick: showEarlier }, icon('down', 's'), n ? 'Show ' + plural(n, 'earlier message', 'earlier messages') : 'Show earlier messages'));
    }
    for (const m of t.messages) kids.push(card(m));
    col.replaceChildren(...kids);
  }
  async function showEarlier(ev) {
    const t = state.thread;
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const data = await api('/api/thread?threadId=' + t.id + '&full=1&around=' + t.topSeq + '&radius=50');
      if (!state.thread || state.thread.id !== t.id) return;
      const have = new Set(t.messages.map((m) => m.id));
      const fresh = data.messages.filter((m) => !have.has(m.id));
      t.messages = fresh.concat(t.messages).sort((a, b) => a.seq - b.seq);
      t.topSeq = t.messages[0].seq;
      t.omitted = Math.max(0, t.omitted - fresh.length);
      t.hasEarlier = fresh.length > 0 && (t.mode === 'latest' ? t.omitted > 0 : t.topSeq > 1);
      const scroll = $('.tv-scroll', el.view);
      const before = scroll.scrollHeight - scroll.scrollTop;
      renderCards();
      scroll.scrollTop = scroll.scrollHeight - before;
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  }
  const nearBottom = (s) => s.scrollHeight - s.scrollTop - s.clientHeight < 140;
  const DELIV = { queued: ['clock', 'Queued'], sent: ['arrow', 'Sent'], delivered: ['check', 'Delivered'], acknowledged: ['check2', 'Acknowledged'], replied: ['reply', 'Replied'], unknown: ['clock', 'Updating'] };
  function delivRow(dels) {
    return h('div', { class: 'deliv' },
      dels.slice(0, 8).map((d) => {
        const info = DELIV[d.state] || ['clock', d.state];
        return h('span', { class: 'dchip ' + d.state, title: nameOf(d.recipient) + ': ' + info[1].toLowerCase() }, avatar(d.recipient, 's'), icon(info[0], 'xs'), h('span', { class: 'sr-only', text: nameOf(d.recipient) + ' ' + info[1].toLowerCase() }));
      }),
      dels.length > 8 ? h('span', { class: 'dchip more num', title: dels.slice(8).map((d) => nameOf(d.recipient)).join(', '), text: '+' + (dels.length - 8) }) : null);
  }
  /* Waiting on the owner: delivered to them and not yet acknowledged or replied to. 'unknown' is a live message
     whose states are still being read; the owner being a recipient means it is waiting. */
  const WAIT_STATES = new Set(['queued', 'sent', 'delivered', 'unknown']);
  const isWaiting = (m) => !!state.owner && (m.deliveries || []).some((d) => d.recipient === state.owner && WAIT_STATES.has(d.state));
  function threadWaitingIds(t) {
    const ids = new Set(t.messages.filter(isWaiting).map((m) => m.id));
    const e = state.inbox && state.inbox.threads.find((x) => x.threadId === t.id);
    if (e) (e.messages || []).forEach((m) => ids.add(m.id));
    return [...ids];
  }
  function paintHead() {
    const t = state.thread;
    const pillSlot = $('#tv-wait', el.view);
    const actSlot = $('#tv-done', el.view);
    if (!t || !pillSlot || !actSlot) return;
    const ids = threadWaitingIds(t);
    pillSlot.replaceChildren(ids.length ? h('span', { class: 'badge waiting num', title: plural(ids.length, 'message', 'messages') + ' waiting on you', text: 'Waiting on you: ' + fmtN(ids.length) }) : '');
    const had = actSlot.contains(document.activeElement);
    actSlot.replaceChildren(ids.length ? h('button', { type: 'button', class: 'btn btn-outline btn-s', id: 'tv-done-btn', onclick: () => markDone(threadWaitingIds(t)) }, icon('check2', 's'), h('span', { class: 'btn-text', text: 'Mark done' })) : '');
    if (had && !ids.length) { const d = $('.dock textarea', el.view); if (d) d.focus(); }
  }
  /** Ack message ids for the owner, patch what is on screen, refresh the queue. Returns how many were marked. */
  async function markDone(ids, opts = {}) {
    if (!ids.length) return 0;
    const res = await api('/api/ack', { method: 'POST', body: { ids } });
    const acked = res && res.acknowledged ? res.acknowledged : [];
    const n = acked.length;
    // The bus only acknowledges deliveries it has handed over (sent or delivered); say so rather than claim success.
    // After a reply the delivery is already 'replied', so that path accepts an empty result.
    if (!n && !opts.lenient) throw new Error('The bus did not mark these done. They may still be queued.');
    if (n && !opts.quiet) toast('Marked ' + fmtN(n) + ' done');
    const done = new Set(acked);
    if (state.thread) {
      for (const m of state.thread.messages) {
        if (!done.has(m.id)) continue;
        (m.deliveries || []).forEach((d) => { if (d.recipient === state.owner && WAIT_STATES.has(d.state)) d.state = 'acknowledged'; });
        paintFoot(m);
      }
    }
    await loadInbox().catch(() => {});
    refreshSoon();
    return n;
  }
  async function markDoneUi(ids) {
    try { await markDone(ids); hideRowAct(true); } catch (e) { toast(e.message, 'err'); }
  }
  function actButtons(m) {
    if (!isWaiting(m)) return [h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reply to m' + m.id, onclick: () => openReply(m) }, icon('reply', 's'), 'Reply')];
    return [
      h('button', { type: 'button', class: 'btn btn-outline btn-s approve', 'aria-label': 'Approve m' + m.id, onclick: () => openReply(m, { verdict: 'agree', prefill: 'AGREE ' }) }, icon('check', 's'), 'Approve'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reject m' + m.id, onclick: () => openReply(m, { verdict: 'disagree', prefill: 'DISAGREE ' }) }, icon('x', 's'), 'Reject'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Answer m' + m.id, onclick: () => openReply(m) }, icon('reply', 's'), 'Answer'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Mark done, m' + m.id, onclick: async () => {
        try { await markDone([m.id]); const b = $('#m-' + m.id + ' .msg-acts button', el.view); if (b) b.focus(); } catch (e) { toast(e.message, 'err'); }
      } }, icon('check2', 's'), 'Mark done'),
    ];
  }
  /** Repaint one card's delivery chips and action row in place (keeps the reply slot untouched). */
  function paintFoot(m) {
    const c = $('#m-' + m.id, el.view);
    if (!c) return;
    c.classList.toggle('waiting', isWaiting(m));
    const dv = $('.deliv', c);
    if (dv) dv.replaceWith(delivRow(m.deliveries || []));
    const acts = $('.msg-acts', c);
    if (acts) acts.replaceChildren(...actButtons(m));
    paintHead();
  }
  function card(m) {
    const you = m.sender === state.owner;
    const dels = m.deliveries || [];
    return h('article', { class: 'msg' + (isWaiting(m) ? ' waiting' : ''), id: 'm-' + m.id, 'data-id': m.id, 'data-seq': m.seq, 'aria-label': 'Message m' + m.id + ' from ' + nameOf(m.sender) },
      h('div', { class: 'msg-head' },
        avatar(m.sender, 'm'),
        h('div', { class: 'msg-who' },
          h('span', { class: 'msg-name' + (you ? ' you' : ''), title: m.sender, text: nameOf(m.sender) }),
          timeEl(m.createdAt, 'msg-time'),
          m.kind ? h('span', { class: 'badge k-' + m.kind, text: m.kind }) : null,
          m.verdict ? h('span', { class: 'badge v-' + m.verdict, text: m.verdict }) : null,
          m.inReplyTo ? h('button', { type: 'button', class: 'msg-reply', title: 'Jump to the message this replies to', onclick: () => scrollToMsg(m.inReplyTo, true) }, icon('reply', 'xs'), 'reply to m' + m.inReplyTo) : null),
        h('button', { type: 'button', class: 'idchip', title: 'Copy message id', 'aria-label': 'Copy message id m' + m.id, onclick: () => copyText('m' + m.id) }, 'm' + m.id)),
      h('div', { class: 'msg-body' }, bodyBlock(String(m.body == null ? '' : m.body))),
      m.truncated ? h('p', { class: 'note', text: 'This message was truncated by the sender.' }) : null,
      m.supersedes ? h('p', { class: 'note', text: 'Supersedes m' + m.supersedes }) : null,
      m.references && m.references.length ? h('div', { class: 'msg-refs' }, m.references.slice(0, 6).map((r) => h('span', { class: 'badge mono', title: r, text: r })), m.references.length > 6 ? h('span', { class: 'badge num', text: '+' + (m.references.length - 6) }) : null) : null,
      h('div', { class: 'msg-foot' },
        delivRow(dels),
        h('div', { class: 'msg-acts' }, actButtons(m))),
      h('div', { class: 'reply-slot', hidden: true }));
  }
  function scrollToMsg(id, flash) {
    const c = $('#m-' + id, el.view);
    if (!c) { toast('m' + id + ' is not in this window of the thread.'); return; }
    c.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    if (flash) { c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1300); }
  }

  /* inline reply composer */
  function closeReply() {
    if (!state.openReply) return;
    const { slot } = state.openReply;
    slot.replaceChildren(); slot.hidden = true;
    state.openReply = null;
  }
  const KEYWORD = { agree: 'AGREE', disagree: 'DISAGREE', info: 'INFO', choice: 'CHOICE' };
  function openReply(m, o = {}) {
    closeReply();
    const c = $('#m-' + m.id, el.view);
    if (!c) return;
    const slot = $('.reply-slot', c);
    const waiting = isWaiting(m);
    const body0 = String(m.body || '');
    const canChoice = m.kind === 'question' || /^\s*CHOICE\b/i.test(body0) || /CHOICE\s*</.test(body0);
    let verdict = o.verdict || null;
    const ta = h('textarea', { 'aria-label': 'Reply to ' + nameOf(m.sender), placeholder: 'Reply to ' + nameOf(m.sender) });
    ta.value = o.prefill || '';
    const err = h('p', { class: 'err', role: 'alert' });
    const send = h('button', { type: 'button', class: 'btn btn-primary btn-s', disabled: true, text: waiting ? 'Send and mark done' : 'Send reply' });
    const bare = (t) => /^\s*(AGREE|DISAGREE|INFO|CHOICE)?\s*$/i.test(t);
    const ok = () => { const t = ta.value.trim(); return !!t && !(verdict === 'choice' && bare(t)); };
    const opts = [{ value: null, label: 'No verdict' }].concat(VERDICTS.filter((v) => v !== 'choice' || canChoice || verdict === 'choice').map((v) => ({ value: v, label: v })));
    const radios = radioGroup(opts, verdict, (v) => {
      verdict = v;
      if (bare(ta.value)) ta.value = v ? KEYWORD[v] + ' ' : '';
      send.disabled = !ok();
    }, 'Verdict');
    ta.addEventListener('input', () => { autogrow(ta); send.disabled = !ok(); });
    const doSend = async () => {
      if (!ok() || send.disabled) return;
      send.disabled = true; err.textContent = '';
      let text = ta.value;
      if (verdict && !new RegExp('^\\s*' + KEYWORD[verdict], 'i').test(text)) text = KEYWORD[verdict] + ' ' + text;
      try {
        await api('/api/reply', { method: 'POST', body: Object.assign({ messageId: m.id, body: text }, verdict ? { verdict } : {}) });
      } catch (e) { err.textContent = e.message; send.disabled = false; return; }
      if (state.openReply && state.openReply.slot === slot) closeReply();
      if (waiting) {
        try { await markDone([m.id], { quiet: true, lenient: true }); toast('Replied and marked done'); } catch (e) { toast('Replied, but could not mark done: ' + e.message, 'err'); }
      } else toast('Reply sent');
      syncThread();
      refreshDeliveries();
      refreshSoon();
    };
    send.addEventListener('click', doSend);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doSend(); }
      else if (e.key === 'Escape') { e.stopPropagation(); closeReply(); const b = $('.msg-acts button', c); if (b) b.focus(); }
    });
    slot.append(h('div', { class: 'rc fade-in' }, ta, radios, err,
      h('div', { class: 'rc-row' }, h('span', { class: 'muted', style: { fontSize: '12px' }, text: MOD + ' Enter to send' }), h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn btn-ghost btn-s', onclick: closeReply, text: 'Cancel' }), send)));
    slot.hidden = false;
    state.openReply = { slot, id: m.id };
    send.disabled = !ok();
    autogrow(ta);
    c.scrollIntoView({ block: 'nearest' });
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  function replyToLast() {
    const t = state.thread;
    if (!t || !t.messages.length) return;
    openReply(t.messages[t.messages.length - 1]);
  }
  function approveNewest() {
    const t = state.thread;
    const m = t && t.messages.slice().reverse().find(isWaiting);
    if (!m) { toast('Nothing waiting on you in this thread.'); return; }
    openReply(m, { verdict: 'agree', prefill: 'AGREE ' });
  }
  /** Fetch the newest window and append anything not yet shown. */
  async function syncThread() {
    const t = state.thread;
    if (!t || t.mode !== 'latest') return;
    try {
      const data = await api('/api/thread?threadId=' + t.id + '&full=1');
      if (!state.thread || state.thread.id !== t.id) return;
      const have = new Set(state.thread.messages.map((m) => m.id));
      data.messages.slice().sort((a, b) => a.seq - b.seq).filter((m) => !have.has(m.id)).forEach((m) => appendLive(m));
    } catch (_) { /* SSE will catch up */ }
  }
  let delivTimer = 0;
  function refreshDeliveriesSoon() {
    clearTimeout(delivTimer);
    delivTimer = setTimeout(refreshDeliveries, 1500);
  }
  /** Re-read the open window and repaint each card's delivery chips in place. */
  async function refreshDeliveries() {
    const t = state.thread;
    if (!t || t.mode !== 'latest') return;
    try {
      const data = await api('/api/thread?threadId=' + t.id + '&full=1');
      if (!state.thread || state.thread.id !== t.id) return;
      for (const fresh of data.messages) {
        const known = t.messages.find((x) => x.id === fresh.id);
        if (!known || !$('#m-' + fresh.id, el.view)) continue;
        known.deliveries = fresh.deliveries || [];
        paintFoot(known);
      }
    } catch (_) { /* the next live message tries again */ }
  }
  function appendLive(m) {
    const t = state.thread;
    if (!t || t.mode !== 'latest' || m.threadId !== t.id || t.messages.some((x) => x.id === m.id)) return;
    // The live feed carries recipients but not their states: show them as updating, then read the real ones.
    if (!m.deliveries) { m.deliveries = (m.recipients || []).map((r) => ({ recipient: r, state: 'unknown' })); refreshDeliveriesSoon(); }
    const scroll = $('.tv-scroll', el.view);
    const col = $('#tv-col', el.view);
    if (!scroll || !col) return;
    const stick = nearBottom(scroll);
    t.messages.push(m);
    t.latestSeq = Math.max(t.latestSeq, m.seq);
    const c = card(m);
    c.classList.add('flash');
    col.append(c);
    paintHead();
    const cnt = $('#tv-count', el.view);
    if (cnt) cnt.textContent = plural(threadCount(t), 'message', 'messages');
    if (stick) scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
    else { $('#newpill', el.view).hidden = false; announce('New messages in this thread'); }
  }

  /* ---------- radio group (kind, verdict) ---------- */
  function radioGroup(options, value, onChange, label) {
    const wrap = h('div', { class: 'pills', role: 'radiogroup', 'aria-label': label });
    const btns = options.map((o) => h('button', { type: 'button', class: 'pill', role: 'radio', text: o.label }));
    const paint = (v) => btns.forEach((b, i) => { const on = options[i].value === v; b.setAttribute('aria-checked', String(on)); b.setAttribute('tabindex', on ? '0' : '-1'); });
    btns.forEach((b, i) => {
      b.addEventListener('click', () => { paint(options[i].value); onChange(options[i].value); });
      b.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const j = (i + d + options.length) % options.length;
        paint(options[j].value); onChange(options[j].value); btns[j].focus();
      });
    });
    wrap.append(...btns);
    paint(value);
    wrap.set = paint;
    return wrap;
  }
  function autogrow(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 320) + 'px'; }

  /* ---------- layers (palette, composer sheet, shortcuts) ---------- */
  const layers = [];
  function openLayer(layer, focusEl, onClose) {
    if (layers.some((l) => l.el === layer)) return;
    layer.hidden = false;
    void layer.offsetWidth;
    layer.classList.add('open');
    layers.push({ el: layer, opener: document.activeElement, onClose });
    if (focusEl) focusEl.focus();
  }
  function closeLayer(layer) {
    const i = layers.findIndex((l) => l.el === layer);
    if (i < 0) return;
    const [l] = layers.splice(i, 1);
    layer.classList.remove('open');
    setTimeout(() => { if (!layers.some((x) => x.el === layer)) layer.hidden = true; }, reduced ? 0 : 260);
    if (l.opener && l.opener.focus && document.contains(l.opener)) l.opener.focus();
    if (l.onClose) l.onClose();
  }
  function trapTab(e, layer) {
    const f = [...layer.querySelectorAll('button:not([disabled]), input, textarea, [tabindex="0"]')].filter((n) => !n.closest('[hidden]') && n.offsetParent !== null);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  /* palette */
  const pal = { items: [], active: 0, mode: 'normal', hits: [], q: '', kinds: new Set(), current: false };
  function markText(snippet) {
    const out = [];
    String(snippet || '').split(/(\[[^\]]*\])/).forEach((part) => {
      if (part.length > 2 && part[0] === '[' && part[part.length - 1] === ']') out.push(h('mark', { text: part.slice(1, -1) }));
      else if (part) out.push(part);
    });
    return out;
  }
  function openPalette() {
    pal.mode = 'normal'; pal.q = '';
    el.palInput.value = '';
    buildPalette();
    palFilterVis();
    openLayer(el.palLayer, el.palInput);
  }
  function paletteItems(q) {
    const ql = q.trim().toLowerCase();
    const groups = [];
    if (ql) groups.push({ label: 'Messages', items: [{ icon: 'search', title: 'Search messages for \u201c' + q.trim() + '\u201d', sub: 'Full text, across every thread', run: () => runSearch(q.trim()), keep: true }] });
    const seen = new Set();
    const all = [];
    state.threads.forEach((t) => { seen.add(t.threadId); all.push({ id: t.threadId, first: t.first, lastAt: t.lastAt }); });
    if (state.inbox) {
      state.inbox.threads.forEach((t) => {
        if (seen.has(t.threadId)) return;
        const k = state.index.get(t.threadId);
        const m = (t.messages || [])[0];
        all.push({ id: t.threadId, first: k ? k.first : (m ? m.firstLine : ''), lastAt: m ? m.createdAt : 0 });
      });
    }
    const th = all.filter((t) => !ql || (t.first || '').toLowerCase().includes(ql) || ('t' + t.id) === ql).slice(0, ql ? 6 : 5);
    if (th.length) groups.push({ label: 'Threads', items: th.map((t) => ({ icon: 'message', title: t.first || '(no subject)', right: t.lastAt ? rel(t.lastAt) : '', run: () => openThread(t.id) })) });
    const ppl = state.peers.filter((p) => !p.isOwner && (!ql || (p.handle + ' ' + (p.display || '')).toLowerCase().includes(ql))).sort((a, b) => PRES_ORDER[a.presence] - PRES_ORDER[b.presence]).slice(0, ql ? 6 : 4);
    if (ppl.length) groups.push({ label: 'People', items: ppl.map((p) => ({ icon: 'users', title: p.display || p.handle, sub: p.display ? p.handle : null, right: PRES_WORD[p.presence], run: () => openPeerPanel(p.handle) })) });
    const acts = [
      { icon: 'plus', title: 'New message', right: 'c', run: () => openComposer() },
      { icon: 'inbox', title: 'Waiting on you', right: 'g w', run: () => setView('waiting') },
      { icon: 'message', title: 'All threads', right: 'g a', run: () => setView('all') },
      { icon: state.themeDark ? 'sun' : 'moon', title: 'Switch theme', run: toggleTheme },
      { icon: 'keyboard', title: 'Keyboard shortcuts', right: '?', run: () => setTimeout(openKeys, 270) },
    ].filter((a) => !ql || a.title.toLowerCase().includes(ql));
    if (acts.length) groups.push({ label: 'Actions', items: acts });
    return groups;
  }
  function buildPalette() {
    let groups;
    if (pal.mode === 'hits') {
      groups = pal.hits.length ? [{ label: 'Messages matching \u201c' + pal.q + '\u201d', items: pal.hits.map((hit) => ({ icon: 'message', title: hit.firstLine || '(no subject)', snippet: hit.snippet, right: nameOf(hit.sender) + ' \u00b7 ' + rel(hit.createdAt), run: () => openThread(hit.threadId, { around: hit.seq, hl: hit.seq }) })) }] : [];
    } else groups = paletteItems(el.palInput.value);
    pal.items = [];
    const parts = [];
    let gi = 0;
    for (const g of groups) {
      const gid = 'pal-g' + (gi++);
      parts.push(h('div', { class: 'pal-group', role: 'group', 'aria-labelledby': gid },
        h('div', { class: 'pal-label', id: gid, text: g.label }),
        g.items.map((it) => {
          const idx = pal.items.length;
          pal.items.push(it);
          return h('div', { class: 'pal-item', role: 'option', id: 'pal-opt-' + idx, 'aria-selected': 'false', 'data-i': idx, onmousemove: () => { if (pal.active !== idx) setPalActive(idx, false); }, onclick: () => runPalItem(idx) },
            h('span', { class: 'pal-ic' }, icon(it.icon, 's')),
            h('span', { class: 'pal-t' }, h('b', { text: it.title }), it.snippet ? h('small', null, markText(it.snippet)) : (it.sub ? h('small', { text: it.sub }) : null)),
            it.right ? h('span', { class: 'pal-r', text: it.right }) : null);
        })));
    }
    if (!pal.items.length) parts.push(empty('search', pal.mode === 'hits' ? 'No messages match' : 'No results', pal.mode === 'hits' ? 'Try fewer or different words.' : 'Try a person, a thread subject or a command.'));
    el.palList.replaceChildren(...parts);
    pal.active = 0;
    setPalActive(0, false);
  }
  function setPalActive(i, scroll) {
    if (!pal.items.length) { el.palInput.removeAttribute('aria-activedescendant'); return; }
    i = Math.max(0, Math.min(pal.items.length - 1, i));
    pal.active = i;
    el.palList.querySelectorAll('[role="option"]').forEach((o) => o.setAttribute('aria-selected', String(Number(o.dataset.i) === i)));
    el.palInput.setAttribute('aria-activedescendant', 'pal-opt-' + i);
    if (scroll) { const n = $('#pal-opt-' + i, el.palList); if (n) n.scrollIntoView({ block: 'nearest' }); }
  }
  function runPalItem(i) {
    const it = pal.items[i];
    if (!it) return;
    if (it.keep) { it.run(); return; }
    closeLayer(el.palLayer);
    setTimeout(it.run, 0);
  }
  /** Filters apply to searches: shown once there is text to search for or results on screen. */
  function palFilterVis() { el.palFilters.hidden = !(pal.mode === 'hits' || el.palInput.value.trim()); }
  function buildPalFilters() {
    const paint = () => el.palFilters.querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === '__cur' ? pal.current : pal.kinds.has(b.dataset.k))));
    const change = () => { paint(); if (pal.mode === 'hits') runSearch(el.palInput.value.trim()); };
    el.palFilters.replaceChildren(
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Kinds' }, KINDS.map((k) => h('button', { type: 'button', class: 'chip', 'data-k': k, 'aria-pressed': 'false', onclick: () => { if (pal.kinds.has(k)) pal.kinds.delete(k); else pal.kinds.add(k); change(); } }, k))),
      h('button', { type: 'button', class: 'chip cur', 'data-k': '__cur', 'aria-pressed': 'false', title: 'Hide decisions that were replaced', onclick: () => { pal.current = !pal.current; change(); } }, 'Current decisions only'),
      h('span', { class: 'f-hint' }, 'Tip: from:name limits to one sender'));
  }
  async function runSearch(raw) {
    if (!raw) return;
    let q = raw;
    let sender = '';
    const fm = /(?:^|\s)from:(\S+)/i.exec(q);
    if (fm) { sender = fm[1]; q = q.replace(fm[0], ' ').trim(); }
    el.palList.replaceChildren(h('div', { class: 'sk-row' }, sk('60%', '14px'), sk('80%', '12px')));
    try {
      const qs = '&limit=20' + (pal.kinds.size ? '&kinds=' + [...pal.kinds].join(',') : '') + (sender ? '&sender=' + encodeURIComponent(sender) : '') + (pal.current ? '&current=1' : '');
      const data = q ? await api('/api/search?q=' + encodeURIComponent(q) + qs) : { hits: [] };
      if (el.palInput.value.trim() !== raw) return;
      pal.mode = 'hits'; pal.hits = data.hits || []; pal.q = q || raw;
      buildPalette();
      palFilterVis();
    } catch (e) { toast(e.message, 'err'); buildPalette(); }
  }
  function palKeys(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setPalActive(pal.active + 1, true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setPalActive(pal.active - 1, true); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalItem(pal.active); }
  }

  /* recipient picker: peers (live first) and, optionally, groups */
  let uid = 0;
  // Groups are addressed as @name: the broker resolves a bare name to a peer first, @name always to the group.
  const isGroupName = (n) => n.startsWith('@') || (!state.peerMap.has(n) && state.groups.some((g) => g.name === n));
  function groupAv(cls) { return h('span', { class: 'av gi' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' }, icon('users', 'xs')); }
  function makePicker(cfg) {
    const id = 'pk' + (++uid);
    const input = h('input', { id: id + '-in', type: 'text', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': id + '-list', 'aria-autocomplete': 'list', 'aria-label': cfg.label || null, placeholder: cfg.placeholder || 'Type a name', autocomplete: 'off', spellcheck: 'false' });
    const list = h('div', { class: 'suggest', id: id + '-list', role: 'listbox', 'aria-label': cfg.groups ? 'People and groups' : 'People', hidden: true });
    const wrap = h('div', { class: 'picker' }, h('div', { class: 'to-box' }, cfg.chips || null, input), list);
    let items = [];
    let cur = 0;
    const hide = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
    const find = () => {
      const q = input.value.trim().toLowerCase();
      const ex = new Set(cfg.exclude());
      const ps = state.peers.filter((p) => !p.isOwner && !ex.has(p.handle) && (!q || (p.handle + ' ' + (p.display || '')).toLowerCase().includes(q)))
        .sort((a, b) => PRES_ORDER[a.presence] - PRES_ORDER[b.presence]).slice(0, cfg.groups ? 6 : 8).map((p) => ({ value: p.handle, peer: p }));
      const gs = cfg.groups ? state.groups.filter((g) => !ex.has('@' + g.name) && (!q || g.name.toLowerCase().includes(q.replace(/^@/, '')))).slice(0, 3).map((g) => ({ value: '@' + g.name, group: g })) : [];
      return ps.concat(gs);
    };
    const pick = (v) => { input.value = ''; hide(); cfg.onPick(v); };
    const mark = () => {
      list.querySelectorAll('[role="option"]').forEach((o, i) => o.setAttribute('aria-selected', String(i === cur)));
      input.setAttribute('aria-activedescendant', id + '-o' + cur);
    };
    const show = () => {
      items = find(); cur = 0;
      if (!items.length) { hide(); return; }
      list.replaceChildren(...items.map((it, i) => h('div', { class: 'opt', role: 'option', id: id + '-o' + i, 'aria-selected': String(i === 0), onmousedown: (e) => { e.preventDefault(); pick(it.value); } },
        it.peer
          ? [avatar(it.peer.handle, 's', it.peer.presence), h('span', { class: 'opt-name', text: it.peer.display || it.peer.handle }), h('span', { class: 'opt-sub', text: it.peer.display ? it.peer.handle : PRES_WORD[it.peer.presence] })]
          : [groupAv('s'), h('span', { class: 'opt-name', text: it.group.name }), h('span', { class: 'opt-sub', text: 'Group \u00b7 ' + plural(it.group.members.length, 'member', 'members') })])));
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      mark();
    };
    input.addEventListener('input', () => { cfg.onError(''); show(); });
    input.addEventListener('focus', show);
    input.addEventListener('blur', hide);
    input.addEventListener('keydown', (e) => {
      const open = !list.hidden;
      if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(); else { cur = (cur + 1) % items.length; mark(); } }
      else if (e.key === 'ArrowUp' && open) { e.preventDefault(); cur = (cur - 1 + items.length) % items.length; mark(); }
      else if ((e.key === 'Enter' || e.key === 'Tab' || e.key === ',') && input.value.trim()) {
        const typed = input.value.trim().toLowerCase();
        const ex = new Set(cfg.exclude());
        const exact = state.peers.find((p) => !p.isOwner && !ex.has(p.handle) && (p.handle.toLowerCase() === typed || (p.display || '').toLowerCase() === typed))
          || (cfg.groups ? state.groups.find((g) => !ex.has(g.name) && g.name.toLowerCase() === typed) : null);
        const choice = exact ? { value: exact.handle || exact.name } : (open && items[cur]);
        e.preventDefault();
        if (choice) pick(choice.value);
        else cfg.onError('No one is called "' + input.value.trim() + '".');
      } else if (e.key === 'Backspace' && !input.value && cfg.onBackspace) cfg.onBackspace();
      else if (e.key === 'Escape' && open) { e.stopPropagation(); hide(); }
    });
    return { el: wrap, input, hide };
  }

  /* message composer, used by the new-message sheet and the thread dock */
  const MODE_HINT = { push: 'Wake them now', notify: 'They see it at their next turn', silent: 'Stored, no notice' };
  function makeComposer(cfg) {
    const id = 'cp' + (++uid);
    const c = { to: (cfg.to || []).slice(), kind: null, mode: null };
    const chips = h('span', { class: 'to-chips' });
    const toErr = h('p', { class: 'err', role: 'alert' });
    const bodyErr = h('p', { class: 'err', role: 'alert' });
    const replErr = h('p', { class: 'err', role: 'alert' });
    const notify = () => { if (cfg.onValid) cfg.onValid(valid()); };
    const renderTo = () => {
      chips.replaceChildren(...c.to.map((hd) => h('span', { class: 'to-chip' }, isGroupName(hd) ? groupAv() : avatar(hd), nameOf(hd),
        h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), onclick: () => { c.to = c.to.filter((x) => x !== hd); renderTo(); picker.input.focus(); } }, icon('x', 'xs')))));
      notify();
    };
    const picker = makePicker({ chips, exclude: () => c.to, groups: true, onError: (m) => { toErr.textContent = m; },
      onPick: (v) => { if (!c.to.includes(v)) c.to.push(v); toErr.textContent = ''; renderTo(); },
      onBackspace: () => { c.to.pop(); renderTo(); } });
    const body = h('textarea', { id: id + '-body', rows: cfg.rows || 5, 'aria-label': cfg.bodyLabel || 'Message', placeholder: cfg.placeholder || 'Write plainly. Blank lines make paragraphs.' });
    const kindOpts = [{ value: null, label: 'None' }].concat(KINDS.map((k) => ({ value: k, label: k })));
    const onKind = (v) => { c.kind = v; paintMore(); };
    const kindEl = cfg.select
      ? h('select', { class: 'sel', 'aria-label': 'Kind', onchange: (e) => onKind(e.target.value || null) }, kindOpts.map((o) => h('option', { value: o.value || '', text: o.value ? o.label : 'No kind' })))
      : radioGroup(kindOpts, null, onKind, 'Kind');
    const dflt = () => (c.kind === 'fyi' || c.kind === 'status' ? 'notify' : 'push');
    const effMode = () => c.mode || dflt();
    const modeHint = h('p', { class: 'hint-l', id: id + '-mh' });
    const modeEl = radioGroup([{ value: 'push', label: 'Push' }, { value: 'notify', label: 'Notify' }, { value: 'silent', label: 'Silent' }], 'push', (v) => { c.mode = v; paintMore(); }, 'Delivery');
    const refs = h('textarea', { id: id + '-refs', class: 'sm', rows: 2, 'aria-label': 'References', placeholder: 'Paths or message ids, separated by commas or new lines' });
    const repl = h('input', { id: id + '-repl', type: 'text', 'aria-label': 'Replaces decision', placeholder: 'm123', autocomplete: 'off', spellcheck: 'false' });
    const replField = h('div', { class: 'field', hidden: true }, h('label', { for: repl.id, text: 'Replaces decision' }), repl, replErr);
    function paintMore() {
      modeEl.set(effMode());
      modeHint.textContent = MODE_HINT[effMode()];
      replField.hidden = !(c.kind === 'decision' || c.kind === 'pivot');
    }
    const moreBox = h('div', { class: 'more-box fade-in', id: id + '-more', hidden: true },
      h('div', { class: 'field' }, h('span', { class: 'label', text: 'Delivery' }), modeEl, modeHint),
      h('div', { class: 'field' }, h('label', { for: refs.id, text: 'References' }), refs),
      replField);
    const moreBtn = h('button', { type: 'button', class: 'toggle-more more-btn-t', 'aria-expanded': 'false', 'aria-controls': moreBox.id }, icon('sliders', 'xs'), 'More options');
    const setMore = (open) => { moreBox.hidden = !open; moreBtn.setAttribute('aria-expanded', String(open)); };
    moreBtn.addEventListener('click', () => setMore(moreBox.hidden));
    function valid() { return c.to.length > 0 && body.value.trim().length > 0; }
    let sending = false;
    async function send() {
      if (sending || !valid()) return;
      bodyErr.textContent = ''; replErr.textContent = '';
      const payload = { to: c.to.slice(), body: body.value };
      if (c.kind) payload.kind = c.kind;
      if (cfg.threadId) payload.threadId = cfg.threadId;
      if (c.mode) payload.mode = c.mode;
      const refList = refs.value.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
      if (refList.length) payload.references = refList;
      if (!replField.hidden && repl.value.trim()) {
        const mm = /^m?(\d+)$/i.exec(repl.value.trim());
        if (!mm) { replErr.textContent = 'Use a message id like m123.'; setMore(true); repl.focus(); return; }
        payload.supersedes = Number(mm[1]);
      }
      sending = true;
      if (cfg.onBusy) cfg.onBusy(true);
      try {
        const res = await api('/api/send', { method: 'POST', body: payload });
        await cfg.onSent(res, payload);
      } catch (e) { bodyErr.textContent = e.message; }
      sending = false;
      if (cfg.onBusy) cfg.onBusy(false);
      notify();
    }
    function reset() {
      body.value = ''; body.style.height = ''; refs.value = ''; repl.value = '';
      c.kind = null; c.mode = null;
      if (cfg.select) kindEl.value = ''; else kindEl.set(null);
      bodyErr.textContent = ''; replErr.textContent = '';
      paintMore(); notify();
    }
    body.addEventListener('input', () => { autogrow(body); bodyErr.textContent = ''; notify(); });
    for (const n of [body, refs, repl]) n.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } });
    renderTo(); paintMore();
    return { c, picker, toErr, bodyErr, body, kindEl, moreBtn, moreBox, send, valid, reset };
  }

  /* new-message sheet */
  let sheetCmp = null;
  function openComposer(o = {}) {
    sheetCmp = makeComposer({
      to: o.to,
      onValid: (v) => { el.sendBtn.disabled = !v; },
      onBusy: (b) => { if (b) el.sendBtn.disabled = true; },
      onSent: async (res, payload) => {
        toast('Sent to ' + fmtN((res.deliveries && res.deliveries.length) || payload.to.length));
        closeLayer(el.sheetLayer);
        refreshSoon();
        openThread(res.threadId);
      },
    });
    const m = sheetCmp;
    el.sheetBody.replaceChildren(...[
      o.ctx ? h('p', { class: 'sheet-ctx', text: o.ctx }) : null,
      h('div', { class: 'field' }, h('label', { for: m.picker.input.id, text: 'To' }), m.picker.el, m.toErr),
      h('div', { class: 'field' }, h('span', { class: 'label', text: 'Kind' }), m.kindEl),
      h('div', { class: 'field' }, h('label', { for: m.body.id, text: 'Message' }), m.body, m.bodyErr),
      h('div', { class: 'field' }, m.moreBtn, m.moreBox)].filter(Boolean));
    el.sendBtn.disabled = true;
    openLayer(el.sheetLayer, (o.to && o.to.length) ? m.body : m.picker.input);
  }

  /* docked reply composer at the foot of the thread view */
  const drafts = new Map();
  function buildDock(t) {
    const send = h('button', { type: 'button', class: 'btn btn-primary btn-s', disabled: true }, icon('send', 's'), 'Send');
    const m = makeComposer({
      to: threadParticipants(t).filter((x) => x !== state.owner), threadId: t.id, rows: 1, select: true, bodyLabel: 'Reply in this thread', placeholder: 'Reply in this thread',
      onValid: (v) => { send.disabled = !v; },
      onBusy: (b) => { if (b) send.disabled = true; },
      onSent: async (res, payload) => {
        toast('Sent to ' + fmtN((res.deliveries && res.deliveries.length) || payload.to.length));
        m.reset();
        refreshSoon();
        drafts.delete(t.id);
        if (!state.thread || state.thread.id !== t.id) return;
        if (state.thread.mode === 'latest') { await syncThread(); const sc = $('.tv-scroll', el.view); if (sc) sc.scrollTop = sc.scrollHeight; }
        else openThread(t.id);
      },
    });
    send.addEventListener('click', m.send);
    // A draft survives switching threads and coming back.
    m.body.addEventListener('input', () => { if (m.body.value) drafts.set(t.id, m.body.value); else drafts.delete(t.id); });
    if (drafts.has(t.id)) { m.body.value = drafts.get(t.id); m.body.dispatchEvent(new Event('input')); }
    return h('div', { class: 'dock' }, h('div', { class: 'dock-in' },
      h('div', { class: 'dock-to' }, h('label', { class: 'label', for: m.picker.input.id, text: 'To' }), m.picker.el),
      m.toErr,
      m.body, m.bodyErr,
      h('div', { class: 'dock-foot' }, m.kindEl, m.moreBtn, h('span', { class: 'spacer' }), h('span', { class: 'hint' }, h('kbd', { text: MOD + ' Enter' })), send),
      m.moreBox));
  }

  /* confirm dialog (destructive actions) */
  function confirmDialog(o) {
    return new Promise((resolve) => {
      let ok = false;
      el.confirmTitle.textContent = o.title;
      el.confirmText.textContent = o.text;
      el.confirmOk.textContent = o.confirmLabel || 'Confirm';
      el.confirmOk.onclick = () => { ok = true; closeLayer(el.confirmLayer); };
      el.confirmCancel.onclick = () => closeLayer(el.confirmLayer);
      openLayer(el.confirmLayer, el.confirmCancel, () => resolve(ok));
    });
  }

  /* side panels: person and group */
  function showPanel(title, body, foot, focus) {
    el.panelTitle.textContent = title;
    el.panelBody.replaceChildren(...body.filter(Boolean));
    el.panelFoot.replaceChildren(...foot.filter(Boolean));
    el.panelFoot.hidden = !el.panelFoot.children.length;
    if (!layers.some((l) => l.el === el.panelLayer)) openLayer(el.panelLayer, null);
    const f = focus || el.panelClose;
    f.focus();
  }
  const closePanel = () => closeLayer(el.panelLayer);
  async function groupCall(action, name, members) {
    // The broker's create ignores members, so seed them with an add right after.
    let r = await api('/api/groups', { method: 'POST', body: Object.assign({ action, name }, action !== 'create' && members ? { members } : {}) });
    if (action === 'create' && members && members.length) r = await api('/api/groups', { method: 'POST', body: { action: 'add', name, members } });
    await loadGroups();
    return r;
  }
  function presenceLine(p) {
    const since = peerSince(p);
    if (p.presence === 'busy') return 'busy' + (since != null ? ' for ' + rel(since, true) : '');
    if (p.presence === 'idle') return 'idle' + (since != null ? ' ' + rel(since, true) : '');
    if (p.presence === 'online') return 'online';
    return 'offline' + (since != null ? ' since ' + DATE_FULL.format(since) : '');
  }
  function openPeerPanel(handle) {
    const p = peerOf(handle);
    if (!p) return;
    const name = p.display || p.handle;
    const mine = state.groups.filter((g) => g.members.includes(handle));
    const kv = (k, v) => [h('dt', { text: k }), h('dd', null, v)];
    const addSlot = h('div', { class: 'pp-add', hidden: true });
    const addBtn = h('button', { type: 'button', class: 'btn btn-outline btn-s', 'aria-expanded': 'false', onclick: () => {
      addSlot.hidden = !addSlot.hidden; addBtn.setAttribute('aria-expanded', String(!addSlot.hidden));
      if (!addSlot.hidden) { paintAdd(); const f = $('button, input', addSlot); if (f) f.focus(); }
    } }, icon('userplus', 's'), 'Add to group');
    const addTo = async (gname, create) => {
      try {
        if (create) await groupCall('create', gname, [handle]); else await groupCall('add', gname, [handle]);
        toast('Added ' + name + ' to ' + gname);
        openPeerPanel(handle);
      } catch (e) { toast(e.message, 'err'); }
    };
    function paintAdd() {
      const open = state.groups.filter((g) => !g.members.includes(handle));
      const nameIn = h('input', { type: 'text', 'aria-label': 'New group name', placeholder: 'New group name', autocomplete: 'off', spellcheck: 'false' });
      const make = h('button', { type: 'button', class: 'btn btn-primary btn-s', disabled: true, onclick: () => addTo(nameIn.value.trim(), true), text: 'Create' });
      nameIn.addEventListener('input', () => { make.disabled = !nameIn.value.trim(); });
      nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && nameIn.value.trim()) { e.preventDefault(); addTo(nameIn.value.trim(), true); } });
      addSlot.replaceChildren(
        open.length ? h('div', { class: 'chips' }, open.map((g) => h('button', { type: 'button', class: 'chip', onclick: () => addTo(g.name, false), text: g.name }))) : null,
        h('div', { class: 'inline-new' }, nameIn, make));
    }
    showPanel(name, [
      h('div', { class: 'pp-id' }, avatar(handle, 'l', p.presence),
        h('div', { class: 'pp-id-t' }, h('p', { class: 'pp-name', text: name }),
          h('div', { class: 'pp-handle' }, h('code', { text: handle }), h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Copy handle ' + handle, title: 'Copy handle', onclick: () => copyText(handle, 'handle') }, icon('copy', 's'))))),
      h('dl', { class: 'kv' },
        kv('Client', p.client || 'Unknown'),
        kv('Status', h('span', { class: 'pres' }, h('i', { class: 'dotp ' + p.presence }), presenceLine(p))),
        p.role ? kv('Role', p.role) : null,
        kv('Unanswered', p.unread > 0 ? plural(p.unread, 'message', 'messages') + ' they have not answered' : 'Nothing unanswered')),
      h('section', { class: 'pp-sec' }, h('h3', { text: 'Groups' }),
        mine.length ? h('div', { class: 'chips' }, mine.map((g) => h('button', { type: 'button', class: 'chip', title: 'Open group ' + g.name, onclick: () => openGroupPanel(g.name), text: g.name }))) : h('p', { class: 'muted', text: 'Not in any group.' }),
        h('div', null, addBtn), addSlot),
    ], [
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { closePanel(); setPerson(handle); }, text: 'Show threads with them' }),
      h('button', { type: 'button', class: 'btn btn-primary', id: 'pp-msg', onclick: () => { closePanel(); openComposer({ to: [handle] }); } }, icon('message', 's'), 'Message'),
    ], null);
  }
  function openGroupPanel(name) {
    if (name == null) { openNewGroupPanel(); return; }
    const g = state.groups.find((x) => x.name === name);
    if (!g) { closePanel(); return; }
    const err = h('p', { class: 'err', role: 'alert' });
    const picker = makePicker({ label: 'Add a person', placeholder: 'Add a person', exclude: () => g.members, onError: (m) => { err.textContent = m; },
      onPick: async (hd) => {
        try { await groupCall('add', name, [hd]); toast('Added ' + nameOf(hd)); openGroupPanel(name); const i = $('.picker input', el.panelBody); if (i) i.focus(); } catch (e) { err.textContent = e.message; }
      } });
    const remove = async (hd) => {
      try { await groupCall('remove', name, [hd]); toast('Removed ' + nameOf(hd)); openGroupPanel(name); } catch (e) { err.textContent = e.message; }
    };
    showPanel(name, [
      h('p', { class: 'muted num', text: plural(g.members.length, 'member', 'members') + ' \u00b7 created ' + DATE_SHORT.format(g.createdAt) }),
      h('ul', { class: 'members', 'aria-label': 'Members' }, g.members.length ? g.members.map((hd) => h('li', null,
        avatar(hd, '', peerOf(hd) ? peerOf(hd).presence : null),
        h('span', { class: 'm-t' }, h('b', { text: nameOf(hd) }), peerOf(hd) && peerOf(hd).display ? h('small', { text: hd }) : null),
        h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Remove ' + nameOf(hd) + ' from ' + name, title: 'Remove from group', onclick: () => remove(hd) }, icon('x', 's')))) : h('li', { class: 'muted', text: 'No members yet.' })),
      h('div', { class: 'field' }, h('label', { for: picker.input.id, text: 'Add members' }), picker.el, err),
    ], [
      h('button', { type: 'button', class: 'btn btn-ghost btn-danger-t', onclick: async () => {
        const ok = await confirmDialog({ title: 'Delete group \u201c' + name + '\u201d?', text: 'The group goes away. Its ' + plural(g.members.length, 'member stays', 'members stay') + ' and nothing already sent changes.', confirmLabel: 'Delete group', danger: true });
        if (!ok) return;
        try { await groupCall('delete', name); toast('Deleted group ' + name); closePanel(); } catch (e) { toast(e.message, 'err'); }
      } }, icon('trash', 's'), 'Delete group'),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn btn-primary', id: 'gp-msg', onclick: () => { closePanel(); openComposer({ to: ['@' + name] }); } }, icon('message', 's'), 'Message group'),
    ], null);
  }
  function openNewGroupPanel() {
    const members = [];
    const err = h('p', { class: 'err', role: 'alert' });
    const nameIn = h('input', { id: 'ng-name', type: 'text', placeholder: 'For example reviewers', autocomplete: 'off', spellcheck: 'false' });
    const chips = h('span', { class: 'to-chips' });
    const create = h('button', { type: 'button', class: 'btn btn-primary', disabled: true, text: 'Create group' });
    const paint = () => {
      chips.replaceChildren(...members.map((hd) => h('span', { class: 'to-chip' }, avatar(hd), nameOf(hd),
        h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), onclick: () => { members.splice(members.indexOf(hd), 1); paint(); } }, icon('x', 'xs')))));
      create.disabled = !nameIn.value.trim();
    };
    const picker = makePicker({ chips, label: 'Add members', placeholder: 'Add people', exclude: () => members, onError: (m) => { err.textContent = m; },
      onPick: (hd) => { members.push(hd); err.textContent = ''; paint(); }, onBackspace: () => { members.pop(); paint(); } });
    nameIn.addEventListener('input', () => { err.textContent = ''; paint(); });
    const go = async () => {
      if (create.disabled) return;
      create.disabled = true;
      const name = nameIn.value.trim();
      try { await groupCall('create', name, members.slice()); toast('Created group ' + name); openGroupPanel(name); } catch (e) { err.textContent = e.message; paint(); }
    };
    create.addEventListener('click', go);
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    showPanel('New group', [
      h('div', { class: 'field' }, h('label', { for: 'ng-name', text: 'Name' }), nameIn),
      h('div', { class: 'field' }, h('label', { for: picker.input.id, text: 'Members' }), picker.el),
      err,
    ], [h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'btn btn-ghost', onclick: closePanel, text: 'Cancel' }), create], nameIn);
  }

  /* shortcuts dialog */
  const KEYS = [
    [['j', 'k'], 'Next and previous thread'], [['Enter'], 'Open the focused thread'], [['r'], 'Reply to the last message'], [['c'], 'New message'], [['e'], 'Mark the open thread done'], [['a'], 'Approve the newest waiting message'],
    [['g', 'w'], 'Waiting on you'], [['g', 'a'], 'All threads'], [[MOD, 'K'], 'Search and commands'], [['/'], 'Search and commands'], [['?'], 'This dialog'], [['Esc'], 'Close the top layer'],
  ];
  function openKeys() {
    el.keysList.replaceChildren(...KEYS.flatMap(([ks, d]) => [h('dt', null, ks.map((k) => h('kbd', { text: k }))), h('dd', { text: d })]));
    openLayer(el.keysLayer, el.keysClose);
  }

  /* ---------- narrow sidebar ---------- */
  const mqNarrow = window.matchMedia('(max-width: 1023.98px)');
  function syncSide() { el.side.inert = mqNarrow.matches && !el.app.classList.contains('nav-open'); }
  function openNav() { el.app.classList.add('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'true'); syncSide(); el.peerFilter.focus(); }
  function closeNav() { el.app.classList.remove('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'false'); syncSide(); }

  /* ---------- theme ---------- */
  function paintTheme() {
    const dark = root.dataset.theme === 'dark';
    state.themeDark = dark;
    el.themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon'));
    el.themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  }
  function toggleTheme() {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('murmur-theme', root.dataset.theme); } catch (_) { /* ignore */ }
    paintTheme();
  }

  /* ---------- live stream ---------- */
  function connectSSE() {
    if (es) es.close();
    setConn('connecting');
    es = new EventSource('/api/stream?t=' + encodeURIComponent(token));
    es.onopen = () => { setConn('live'); if (state.stale) { state.stale = false; reloadAll(); } };
    es.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (_) { return; }
      if (state.thread && m.threadId === state.thread.id) appendLive(m);
      refreshSoon();
    });
    es.onerror = () => {
      state.stale = true;
      setConn(es.readyState === EventSource.CLOSED ? 'offline' : 'retry');
      api('/api/status').catch(() => {}); // surfaces a 401 as the expired page
      if (es.readyState === EventSource.CLOSED) { clearTimeout(retryTimer); retryTimer = setTimeout(connectSSE, 3000); }
    };
  }

  /* ---------- keyboard ---------- */
  let gPending = false;
  let gTimer = null;
  function onKey(e) {
    const top = layers[layers.length - 1];
    if (e.key === 'Escape') {
      if (top) { e.preventDefault(); closeLayer(top.el); }
      else if (el.app.classList.contains('nav-open')) closeNav();
      return;
    }
    if (e.key === 'Tab' && top) { trapTab(e, top.el.querySelector('[role="dialog"]') || top.el); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (top && top.el === el.palLayer) closeLayer(el.palLayer); else if (!top) openPalette();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || top) return;
    if (gPending) {
      gPending = false; clearTimeout(gTimer);
      if (e.key === 'w') { e.preventDefault(); setView('waiting'); return; }
      if (e.key === 'a') { e.preventDefault(); setView('all'); return; }
    }
    switch (e.key) {
      case 'j': stepThread(1); break;
      case 'k': stepThread(-1); break;
      case 'r': e.preventDefault(); replyToLast(); break;
      case 'c': e.preventDefault(); openComposer(); break;
      case 'e': {
        // The open thread is what the owner is reading; a focused row only counts when nothing is open.
        const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist [data-id]');
        const id = state.thread ? state.thread.id : f ? Number(f.dataset.id) : state.sel;
        const ent = id != null && state.inbox && state.inbox.threads.find((x) => x.threadId === id);
        if (ent) markDoneUi((ent.messages || []).map((m) => m.id)); else toast('Nothing waiting on you in this thread.');
        break;
      }
      case 'a': e.preventDefault(); approveNewest(); break;
      case 'g': gPending = true; gTimer = setTimeout(() => { gPending = false; }, 1000); break;
      case '?': e.preventDefault(); openKeys(); break;
      case '/': e.preventDefault(); openPalette(); break;
      default:
    }
  }

  /* ---------- boot ---------- */
  function boot() {
    for (const id of ['app', 'side', 'people', 'peer-filter', 'side-foot', 'conn', 'conn-text', 'menu-btn', 'page-title', 'cmdk-btn', 'cmdk-kbd', 'theme-btn', 'new-btn',
      'seg-waiting', 'seg-waiting-n', 'seg-all', 'chips', 'threadlist', 'list-state', 'list-more', 'view', 'palette-layer', 'pal-input', 'pal-list',
      'sheet-layer', 'sheet-title', 'sheet-body', 'sheet-close', 'sheet-cancel', 'send-btn', 'send-kbd', 'pal-filters', 'row-act',
      'panel-layer', 'panel-title', 'panel-body', 'panel-foot', 'panel-close', 'confirm-layer', 'confirm-title', 'confirm-text', 'confirm-cancel', 'confirm-ok',
      'keys-layer', 'keys-list', 'keys-close', 'toasts', 'live', 'expired', 'scrim']) {
      el[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
    }
    el.title = el.pageTitle; el.list = el.threadlist; el.palLayer = el.paletteLayer;
    hydrateIcons(document);
    el.cmdkKbd.textContent = MOD + ' K';
    el.sendKbd.textContent = MOD + ' Enter';
    paintTheme();
    if (!token) { showExpired(); return; }

    el.themeBtn.addEventListener('click', toggleTheme);
    mqDark.addEventListener('change', (e) => {
      let s = null;
      try { s = localStorage.getItem('murmur-theme'); } catch (_) { /* ignore */ }
      if (!s) { root.dataset.theme = e.matches ? 'dark' : 'light'; paintTheme(); }
    });
    el.menuBtn.addEventListener('click', () => (el.app.classList.contains('nav-open') ? closeNav() : openNav()));
    el.scrim.addEventListener('click', closeNav);
    mqNarrow.addEventListener('change', syncSide);
    syncSide();
    el.peerFilter.addEventListener('input', () => { state.peerQ = el.peerFilter.value; renderPeers(); });
    el.peerFilter.addEventListener('keydown', (e) => { if (e.key === 'Escape' && el.peerFilter.value) { e.stopPropagation(); el.peerFilter.value = ''; state.peerQ = ''; renderPeers(); } });
    el.segWaiting.addEventListener('click', () => setView('waiting'));
    el.segAll.addEventListener('click', () => setView('all'));
    el.list.addEventListener('keydown', listKeys);
    el.cmdkBtn.addEventListener('click', openPalette);
    el.newBtn.addEventListener('click', () => openComposer());
    window.addEventListener('popstate', () => { if (state.pane === 'view') showPane('list'); });
    document.addEventListener('keydown', onKey);

    for (const layer of [el.paletteLayer, el.sheetLayer, el.keysLayer, el.panelLayer, el.confirmLayer]) {
      layer.addEventListener('click', (e) => { if (e.target.hasAttribute('data-close')) closeLayer(layer); });
    }
    el.keysClose.addEventListener('click', () => closeLayer(el.keysLayer));
    el.sheetClose.addEventListener('click', () => closeLayer(el.sheetLayer));
    el.sheetCancel.addEventListener('click', () => closeLayer(el.sheetLayer));
    el.palInput.addEventListener('input', () => { pal.mode = 'normal'; buildPalette(); palFilterVis(); });
    el.palInput.addEventListener('keydown', palKeys);
    el.panelClose.addEventListener('click', closePanel);
    el.sendBtn.addEventListener('click', () => { if (sheetCmp) sheetCmp.send(); });
    el.rowAct.addEventListener('click', () => {
      const id = Number(el.rowAct.dataset.id);
      const ent = state.inbox && state.inbox.threads.find((x) => x.threadId === id);
      if (ent) { const row = $('[data-id="' + id + '"]', el.list); markDoneUi((ent.messages || []).map((m) => m.id)); if (row) row.focus({ preventScroll: true }); }
    });
    el.rowAct.addEventListener('mouseleave', () => hideRowAct());
    el.rowAct.addEventListener('focusout', () => hideRowAct());
    el.list.addEventListener('mouseleave', () => hideRowAct());
    el.list.addEventListener('focusout', () => hideRowAct());
    buildPalFilters();

    renderPeers();
    renderList();
    viewEmpty();
    showPane('list');
    connectSSE();
    reloadAll();
    setInterval(refreshTimes, 30000);
    setInterval(() => { if (!document.hidden) loadStatus().catch(() => {}); }, 10000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshTimes(); refreshSoon(); } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
