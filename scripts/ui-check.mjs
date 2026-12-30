// Every page of the dashboard in a real browser, on the demo's invented data: node scripts/ui-check.mjs
// At both widths, and in every window and menu: everything that can be pointed at says what it is in one tooltip, no
// native one is left, axe-core finds nothing, and the tooltip behaves (hover, Tab, redraw, Escape, held touch).
// Needs a build (npm run build) and Chrome or Chromium, see scripts/chrome.mjs.
// SHOTS=<folder> also saves a picture of every state below, at 1024 px too.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { quiet, root, withChrome } from './chrome.mjs';

const SHOTS = process.env.SHOTS;
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }, ...(SHOTS ? [{ width: 1024, height: 768 }] : [])];
// The narrowest phones: every page once, to see that nothing lies over an edge. A touch screen, where buttons are bigger.
const NARROW = { width: 360, height: 780 };
// A phone whose own text is set to 20 px instead of 16: every length grows with it, and nothing may lie over an edge.
const BIG = { width: 390, height: 844, text: 20 };
const onlyEdges = (size) => size === NARROW || size === BIG;
// What can be pressed, or is read out by a name of its own; text is found by its words.
const READ = 'a[href], button, input, select, textarea, summary, [tabindex="0"], [aria-label], [role=img]';
// These scroll up and down: that they can be pushed sideways too is the fault, not an excuse.
const DOWN = '.page, .win-body, .dialog, .menu, .tv-pop';
// Wider than a phone, and the details of a thread still open over it.
const BETWEEN = { width: 870, height: 1262 };
// Pictured in the dark as well.
const DARK = ['files-box', 'files-message', 'files-whole', 'files-compose', 'files-answer', 'thread-named', 'commit-not-asked', 'entire-form', 'entire-plan', 'entire-search', 'entire-review', 'entire-asks', 'entire-except', 'entire-win-approve', 'entire-win-request', 'entire-win-merge', 'entire-win-ready', 'entire-win-withdraw', 'entire-answer', 'entire-approved', 'entire-mem-found', 'entire-mem-open', 'entire-mem-replace', 'entire-mem-half', 'entire-agents', 'entire-nothing', 'entire-quiet', 'entire-looking', 'entire-agents-filling', 'entire-mem-start', 'handoff-session', 'handoff-summary'];
// link, the file of pages/ that answers it, what shows that it is drawn. The addresses are ROUTES in src/dashboard.ts.
const PAGES = [
  ['overview', 'overview', '.att'],
  ['chat', 'chat', '#threadlist [role=option]'],
  ['chat/t180', 'chat', '.msg'],
  ['groups', 'groups', 'a[href$="group/team-api"]'],
  ['group/team-api', 'group', '.thread-row'],
  ['group/team-api/members', 'group', '.tbl, .card-grid'],
  ['group/team-api/decisions', 'group', '.main > main section'],
  ['group/team-api/settings', 'group', '.set-sec'],
  ['sessions', 'sessions', '.tbl tbody tr, .card-grid > *'],
  ['session/load-tester', 'session', '.att'],
  ['entire', 'entire', '.en-row'],
  ['usage', 'usage', '.tbl tbody tr'],
  ['health', 'health', '.mach'],
  ['settings', 'settings', '.set-row'],
  ['search?q=limit', 'search', '.sr-hit'],
  ['map', 'map', '.tr-team'],
  ['map/@team-api', 'map', '.tr-thread'],
  ['map?view=map', 'map', '.mp-svg .mp-name'],
  ['map/@team-api?view=map', 'map', '.mp-svg .mp-name'],
  ['no-such-page', 'missing', '#rail a'],
];
// States that only a few presses reach: name, where to start, what shows it is drawn, then in order what is pressed or run and
// what has to show after it. `into`: what the picture is scrolled to. A step that starts with "go:" answers the address to load.
const ofCommit = (hash) => `go:fetch('/api/commits?hash=${hash}').then((r) => r.json()).then((r) => 'chat/t' + r.commits[0].threads[0].threadId)`;
// Titles may have 90 characters: put in place of one thread's, before the page's modules ask for anything.
// A group only the owner starts threads in, made before the page reads the bus.
const MINE = `document.addEventListener('readystatechange', () => {
  if (document.readyState !== 'interactive') return;
  const post = (b) => fetch('/api/groups', { method: 'POST', body: JSON.stringify({ name: 'quarterly-capacity-plans', members: [], ...b }) });
  post({ action: 'create', members: ['load-tester'] }).then(() => post({ action: 'starters', starters: 'owner' }));
});`;
const LONG = 'Daily report slowed by a missing customer index on the orders table of the warehouse copy A';
const longTitle = `document.addEventListener('readystatechange', () => {
  if (document.readyState !== 'interactive') return;
  const real = window.fetch;
  window.fetch = async (...a) => {
    const res = await real(...a);
    // The demo answers with an object that only has json().
    // The second one stands near the top of the thread list, the first is old.
    const said = ['Daily report slowed by a missing customer index', 'Job queue retries: three or five']
      .reduce((text, title) => text.replaceAll(title, ${JSON.stringify(LONG)}), JSON.stringify(await res.json()));
    return { ok: res.ok, status: res.status, json: async () => JSON.parse(said) };
  };
});`;
const ofTitle = "go:fetch('/api/assistant').then((r) => r.json()).then((r) => 'chat/t' + r.changes.find((c) => c.title.startsWith('Daily report')).threadId)";
// The Entire window: the track of Compare and Record is as wide as its buttons, the foot stays at the bottom of the window
// while the form scrolls, and no field that takes the focus lies behind it.
const entireFits = `run:(() => {
  const body = document.querySelector('#group-layer .win-body');
  const foot = body.querySelector('.en > .win-foot');
  const track = body.querySelector('.seg2');
  const spare = track ? track.offsetWidth - [...track.children].reduce((sum, pill) => sum + pill.offsetWidth, 4) : 0;
  if (Math.abs(spare) > 1) throw new Error('the track is ' + spare + ' px wider than its buttons');
  for (const part of [0, 0.5, 1]) {
    body.scrollTop = (body.scrollHeight - body.clientHeight) * part;
    const off = body.getBoundingClientRect().bottom - foot.getBoundingClientRect().bottom;
    if (Math.abs(off) > 1) throw new Error('the foot is ' + off + ' px above the bottom of the window, scrolled to ' + part);
  }
  for (const field of body.querySelectorAll('.en input, .en textarea, .en .pill, .en .btn-outline')) {
    if (field.disabled || field.tabIndex < 0 || !field.getClientRects().length) continue;
    body.scrollTop = 0;
    field.focus();
    const behind = field.getBoundingClientRect().bottom - foot.getBoundingClientRect().top;
    if (behind > 0.5) throw new Error('the foot hides ' + behind + ' px of a field: ' + window.__c.name(field));
  }
  body.scrollTop = 0;
})()`;
const ENTIRE = ['press:[data-k="entire-setup"]', '.en .seg2', 'press:.en .seg2 .pill:last-child', entireFits];
const HANDOFF = ['press:.ph-btns [data-tip="One page a new session goes on from"]', '.ho-page:not([hidden])'];
// The strands of one point leave it together and cross nowhere, a thread that moved under another takes nothing of its old
// place along, and below each other the group that was pressed stays in sight when a longer one above it shuts.
const STRANDS = `(async () => {
  const all = (s) => [...document.querySelectorAll(s)];
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const necks = new Map();
  for (const path of all('.tr-roots path')) {
    const n = path.getAttribute('d').match(/[-.0-9]+/g).map(Number);
    const from = n[0] + ' ' + n[1];
    if (Math.abs((necks.get(from) ?? n[7]) - n[7]) > 0.2) throw new Error('strands of one point have necks of their own: ' + necks.get(from) + ' and ' + n[7]);
    necks.set(from, n[7]);
  }
  if (!necks.size) throw new Error('no strand is drawn');
  const [one, two] = all('.tr > li > ul > li:has(> .tr-node > .tr-thread)').map((li) => Number(li.dataset.key.slice(1)));
  const real = window.fetch;
  window.fetch = async (...a) => {
    const res = await real(...a);
    if (!String(a[0]).includes('tree=1')) return res;
    const body = structuredClone(await res.json());
    body.threads.find((t) => t.threadId === one).parent = two;
    // Two long groups below each other: only a long one has room to leave the window when the one above it shuts.
    body.threads.filter((t) => t.group === 'team-api').slice(10).forEach((t) => { t.group = 'team-docs'; });
    return { ok: true, status: 200, json: async () => body };
  };
  all('.mp-bar .seg2 .pill').find((b) => b.textContent === 'Week').click();
  await until('the thread under the other', () => all('.tr li[data-key="t' + two + '"] li[data-key="t' + one + '"]').length);
  const way = (li) => getComputedStyle(li.querySelector('.tr-node')).flexDirection;
  for (const li of all('.tr > li > ul > li li')) {
    if (way(li) !== way(li.closest('.tr > li > ul > li'))) throw new Error('a row is mirrored under one that is not: ' + li.dataset.key);
  }
  if (innerWidth >= 1024) return;
  const low = all('.tr > li > .tr-node > .tr-a').find((a) => a.textContent.includes('team-docs'));
  low.scrollIntoView({ block: 'center' });
  low.click();
  await until('the other group', () => low.getAttribute('aria-expanded') === 'true');
  await new Promise((done) => setTimeout(done, 300));
  const { top, bottom } = low.getBoundingClientRect();
  if (top < 0 || bottom > innerHeight) throw new Error('the group that was pressed is out of sight, at ' + top);
})()`;
// A chosen group without a thread in the period is named, and a press on a point without a match opens nothing while looking.
const SHUT = `(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const said = document.querySelector('.tr-hint').textContent;
  if (!said.startsWith('No thread of @no-such-team in this period.')) throw new Error('the empty group is not named: ' + said);
  const find = document.querySelector('.mp-find');
  find.value = 'Job queue retries';
  find.dispatchEvent(new Event('input', { bubbles: true }));
  const open = () => [...document.querySelectorAll('.tr > li > .tr-node > .tr-a[aria-expanded="true"]')].map((a) => a.textContent).join();
  const faded = await until('a point without a match', () => document.querySelector('.tr > li > .tr-node > .tr-a.tr-off'));
  const before = await until('the group with the match', open);
  document.querySelector('.tr > li > .tr-node > .tr-a[aria-expanded="true"]').click();
  await until('it shut', () => !open());
  faded.click();
  await new Promise((done) => setTimeout(done, 200));
  if (open()) throw new Error('a press on a point without a match opened "' + open() + '", before it was "' + before + '"');
})()`;
// What is written in a conversation stays there, for the one it was meant for, and a row says that a reply waits only while one does.
const ANSWERS = `(async () => {
  const $ = (s) => document.querySelector(s);
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const sent = [];
  let busy = 0;
  let fail = null;
  const real = window.fetch;
  window.fetch = async (p, o) => {
    if (o?.method !== 'POST' || !/api.(send|reply)$/.test(p)) return real(p, o);
    sent.push(p.split('/').pop()); busy++;
    await new Promise((done) => setTimeout(done, 200));
    try { return await (fail ? new Promise((done) => {
      fail = () => done({ ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: 'refused' } }) });
    }) : real(p, o)); } finally { busy--; }
  };
  const whom = () => $('#tv-conv .quote:not([hidden]) .q-label')?.textContent;
  const write = (text) => { const box = $('#tv-conv .dock-ta'); box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); };
  const send = () => [...document.querySelectorAll('#tv-conv .dock button')].at(-1).click();
  const [one, two] = [...document.querySelectorAll('.tv-col .msg:has(.replies)')].slice(-2).map((n) => n.id);
  const open = async (row) => { $('#' + row + ' .replies').click(); await until('the conversation', whom); };
  const shut = async () => { $('.conv-back').click(); await until('the thread alone', () => !$('#tv-conv')); };
  const ask = (row) => murmurDemo.post(Number(location.pathname.match(/t([0-9]+)/)[1]), 'reviewer', 'May I?', { sam: 'delivered' },
    { inReplyTo: Number(row.slice(2)), kind: 'question' });
  const waits = (row) => !!$('#' + row + ' .replies .waiting');
  await open(one);
  const first = whom();
  write('One.'); send(); write('Two.');
  if (whom() !== first) throw new Error('the second reply lost whom it answers: ' + whom());
  send();
  await until('both answers', () => sent.length === 2 && !busy);
  if (sent.includes('send')) throw new Error('a reply went to the whole thread');
  write('Yes.');
  const meant = whom();
  await shut(); ask(one); ask(two);
  await until('the mark on both rows', () => waits(one) && waits(two));
  await open(one);
  if (whom() !== meant) throw new Error('words meant for "' + meant + '" now answer "' + whom() + '"');
  // What a live message has read again by itself is over by then.
  await new Promise((done) => setTimeout(done, 1800));
  (await until('Mark done', () => $('#tv-conv [aria-label^="Mark done"]'))).click();
  await new Promise((done) => setTimeout(done, 800));
  if (waits(one)) throw new Error('a row still says that a reply waits after Mark done');
  if (!waits(two)) throw new Error('the other question lost its mark');
  // It is refused after the owner went to another thread and came back.
  const { chatTo } = await import('/jump.js');
  fail = () => {};
  const none = fail;
  write('Later.'); send();
  await until('the reply on its way', () => fail !== none);
  await shut();
  const here = location.pathname;
  chatTo((await (await real('/api/threads?limit=200')).json()).map((t) => '/chat/t' + t.threadId).find((to) => to !== here));
  await until('the other thread', () => !$('#' + one));
  chatTo(here);
  await until('the thread again', () => $('#' + one + ' .replies'));
  await open(one);
  fail();
  await until('its failure', () => !busy);
  await new Promise((done) => setTimeout(done, 100));
  const kept = $('#tv-conv .dock-ta').value;
  if (kept !== 'Later.') throw new Error('a reply that failed lost its text, the box holds "' + kept + '"');
})()`;
// Panels pulled wider. Under 1024 px there is no handle, and each look ends there.
const panels = (body) => `run:(async () => {
  const $ = (s) => document.querySelector(s);
  const wide = (s) => $(s).getBoundingClientRect().width;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const is = async (what, got, want) => {
    for (let i = 0; i < 100 && Math.abs(got() - want) > 1; i++) await new Promise((done) => setTimeout(done, 25));
    if (Math.abs(got() - want) > 1) throw new Error(what + ' is ' + got() + ' px, not ' + want);
  };
  const key = (s, name, shiftKey) => $(s).dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true }));
  if (innerWidth < 1024) {
    const seen = [...document.querySelectorAll('.edge')].filter((n) => n.checkVisibility());
    if (seen.length) throw new Error('a handle on a narrow screen');
    return;
  }
  ${body}
})()`;
const KEYED = panels(`const list = () => wide('#fold-list');
  const usual = list();
  key('.edge-list', 'ArrowRight');
  await is('the list after one arrow', list, usual + rem);
  key('.edge-list', 'ArrowLeft', true);
  await is('the list after Shift and an arrow back', list, usual - 3 * rem);
  key('.edge-list', 'Home');
  await is('the narrowest list', list, 15 * rem);
  key('.edge-list', 'Enter');
  await is('the usual list again', list, usual);
  key('.edge-list', 'Enter');
  await is('the widest list', list, Math.min(40 * rem, innerWidth * 0.36));
  // Said after the frame that drew it.
  await is('what the handle says', () => $('.edge-list').getAttribute('aria-valuenow') * rem, Math.round(list() / rem) * rem);`);
const usualIs = (s, name) => panels(`await is('${name}', () => wide('${s}'), Number(sessionStorage.getItem('${name}') ?? wide('${s}')));
  sessionStorage.setItem('${name}', wide('${s}'));`);
// The pill of the top bar: hidden at none, one and three, the walk through them by press and by w, and an answer that counts down.
const WALK = `(async () => {
  const $ = (s) => document.querySelector(s);
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const { state } = await import('/state.js');
  const { loadInbox, owed } = await import('/store.js');
  const pill = $('#wait-pill');
  await until('the waiting of the demo', () => state.inbox && owed().length);
  await fetch('/api/ack', { method: 'POST', body: JSON.stringify({ ids: owed().map((m) => m.id) }) });
  await loadInbox();
  if (pill.checkVisibility()) throw new Error('the pill shows with nothing waiting');
  const ask = async (thread, text) => {
    const { id } = window.murmurDemo.post(thread, 'api-lead', text, { [state.owner]: 'delivered' }, { kind: 'question' });
    await loadInbox();
    return id;
  };
  const says = (n) => until(n + ' waiting', () => $('#wait-n').textContent === String(n) && pill.checkVisibility());
  const first = await ask(180, 'Which region first?');
  await says(1);
  if (!pill.dataset.tip.endsWith('Which region first? \u00b7 1 of 1')) throw new Error('its tooltip says ' + pill.dataset.tip);
  const other = (await (await fetch('/api/threads?limit=200')).json()).find((t) => t.threadId !== 180 && t.state === 'open' && !t.archived).threadId;
  const ids = [first, await ask(other, 'And then?'), await ask(180, 'May I go on?')];
  await says(3);
  const at = (id) => until('the box answering m' + id, () => location.pathname.endsWith('/m' + id)
    && $('#tv-conv .quote:not([hidden]) .q-label')?.textContent.endsWith(', m' + id) && $('#c-' + id + '.waiting'));
  const press = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true, cancelable: true }));
  pill.click();
  await at(ids[0]);
  press();
  await at(ids[1]);
  pill.click();
  await at(ids[2]);
  press();
  await at(ids[0]);
  const box = $('#tv-conv .dock-ta');
  box.value = 'The north one.';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  [...document.querySelectorAll('#tv-conv .dock button')].at(-1).click();
  await says(2);
  press();
  await at(ids[1]);
  if (innerWidth < 768 && $('#wait-pill .btn-text').getBoundingClientRect().width > 1) throw new Error('the word is not left out on a phone');
  if (innerWidth < 768 && !$('.conv-head .wait-pill').checkVisibility()) throw new Error('no pill in the head of the conversation that covers the bar');
  document.activeElement?.blur();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Y', bubbles: true, cancelable: true }));
  if (document.activeElement !== $('#tv-conv .dock-ta')) throw new Error('a letter after w does not go to the box');
})()`;
// The count on a row and the one in the head walk through what waits in that thread, and only there.
const WALK_THREAD = `(async () => {
  const $ = (s) => document.querySelector(s);
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const { state } = await import('/state.js');
  const { loadInbox, owed } = await import('/store.js');
  await until('the waiting of the demo', () => state.inbox && owed().length);
  await fetch('/api/ack', { method: 'POST', body: JSON.stringify({ ids: owed().map((m) => m.id) }) });
  const ask = (thread, text) => window.murmurDemo.post(thread, 'api-lead', text, { [state.owner]: 'delivered' }, { kind: 'question' }).id;
  const other = (await (await fetch('/api/threads?limit=200')).json()).find((t) => t.threadId !== 180 && t.state === 'open' && !t.archived).threadId;
  const ids = [ask(180, 'Which region first?'), ask(other, 'And then?'), ask(180, 'May I go on?')];
  await loadInbox();
  const row = () => $('#row-180');
  const count = await until('two on the row', () => { const n = $('#row-180 .badge.ink'); return n?.textContent.startsWith('2 ') && n; });
  const own = row().getAttribute('href');
  count.dispatchEvent(new PointerEvent('pointerenter'));
  if (!row().href.split('?')[0].endsWith('/t180/m' + ids[0])) throw new Error('on the count the row leads to ' + row().href);
  count.dispatchEvent(new PointerEvent('pointerleave'));
  if (row().getAttribute('href') !== own) throw new Error('beside the count the row leads to ' + row().href);
  const at = (id) => until('the box answering m' + id, () => location.pathname.endsWith('/t180/m' + id)
    && $('#tv-conv .quote:not([hidden]) .q-label')?.textContent.endsWith(', m' + id) && $('#c-' + id + '.waiting'));
  count.click();
  await at(ids[0]);
  for (const id of [ids[2], ids[0]]) {
    (await until('the count in the head', () => $('#tv-wait a')?.textContent.endsWith(': 2') && $('#tv-wait a'))).click();
    await at(id);
  }
})()`;
// A card that waits: room between the names and the answers, every label as high as the next, and where it is narrow all of it on the text's two edges.
const WAITING_CARD = `(async () => {
  const card = document.querySelector('#tv-conv .msg.waiting:has(.ans-b)');
  const box = (s) => card.querySelector(s).getBoundingClientRect();
  const gap = box('.msg-acts > *').top - box('.foot-to').bottom;
  if (gap < 7) throw new Error(gap + ' px between the names and the answers');
  const high = new Set([...card.querySelectorAll('.foot-to :is(.badge, .dchip)')].map((n) => n.getBoundingClientRect().height));
  if (high.size > 1) throw new Error('the labels are ' + [...high] + ' px high');
  const [answer, words, done, pin] = [box('.ans-b'), box('[data-k=reply]'), box('[data-k=done]'), box('.msg-tools > :not([hidden])')];
  if (Math.max(words.top, done.top, pin.top) >= Math.min(words.bottom, done.bottom, pin.bottom)) throw new Error('Answer, Mark done and Pin are not in one line');
  if (box('.msg-main').width > 30 * parseFloat(getComputedStyle(document.documentElement).fontSize)) return;
  if (words.top < answer.bottom) throw new Error('Answer stands beside the answers');
  if (box('.idchip').bottom > box('.msg-body').top) throw new Error('the id is not beside the name');
  const same = (side, places) => {
    const at = Object.entries(places).map(([what, r]) => [what, Math.round(r[side])]);
    if (Math.max(...at.map(([, x]) => x)) - Math.min(...at.map(([, x]) => x)) > 1) throw new Error('not on one ' + side + ' edge: ' + at.map((a) => a.join(' ')).join(', '));
  };
  same('left', { answer, To: box('.foot-lbl'), text: box('.msg-body') });
  same('right', { answer: [...card.querySelectorAll('.ans-b')].at(-1).getBoundingClientRect(), id: box('.idchip'), text: box('.msg-main') });
  // The longest id there will be for a long time, beside names that end short of it, at it and past the line.
  const [chip, who] = [card.querySelector('.msg-tools > .idchip'), card.querySelector('.msg-name')];
  const real = [chip.textContent, who.textContent];
  chip.textContent = 'm1234567';
  for (const name of ['schema-check', 'release-coordinator1', 'compatibility-reviewer-payments-api']) {
    who.textContent = name;
    const id = chip.getBoundingClientRect();
    const under = [...card.querySelectorAll('.msg-main > .msg-l1 > *')].filter((n) => {
      const r = n.getBoundingClientRect();
      return r.right > id.left && r.left < id.right && r.bottom > id.top && r.top < id.bottom;
    });
    if (under.length) throw new Error('the id lies over ' + under.map((n) => n.textContent).join(', ') + ' beside ' + name);
  }
  [chip.textContent, who.textContent] = real;
})()`;
// A finger opens a thread and comes back: the row has the focus, and no buttons over its time. The keyboard brings them.
const NO_BAR = `(async () => {
  history.back();
  for (let i = 0; i < 200 && !location.pathname.endsWith('/chat'); i++) await new Promise((done) => setTimeout(done, 25));
  await new Promise((done) => setTimeout(done, 300));
  if (!document.activeElement.matches('#threadlist [role=option]')) throw new Error('the row lost the focus to ' + document.activeElement.tagName);
  if (!document.querySelector('#row-act').hidden) throw new Error('the buttons of the row show after a tap');
})()`;
// A finger's handle: half of it outside its panel, both halves in reach of the pointer, and no control under either.
const HANDLES = panels(`await new Promise((done) => setTimeout(done, 600));
  const seen = [...document.querySelectorAll('.edge')].filter((n) => n.checkVisibility());
  if (!seen.length) throw new Error('no handle');
  for (const edge of seen) {
    const r = edge.getBoundingClientRect();
    if (Math.abs(r.width - 1.5 * rem) > 1) throw new Error(edge.className + ' is ' + r.width + ' px to hit');
    for (const x of [r.left + 2, r.right - 2]) {
      const hit = document.elementFromPoint(x, r.top + r.height / 2);
      if (hit !== edge) throw new Error(edge.className + ' is out of reach at ' + (x - r.left) + ' px, there is ' + window.__c.name(hit));
    }
    for (const n of document.querySelectorAll('a[href], button, input, textarea, select')) {
      const b = n.getBoundingClientRect();
      // What reaches across the whole handle runs on under a panel that lies over the thread.
      if (b.left < r.left && b.right > r.right) continue;
      // So does what only just ends under a conversation that lies over the thread.
      const conv = document.querySelector('.tv-conv');
      if (b.left < r.left && conv && getComputedStyle(conv).position === 'absolute' && !conv.contains(n) && edge.classList.contains('edge-conv')) continue;
      if (window.__c.seen(n) && b.left < r.right - 0.5 && r.left < b.right - 0.5 && b.top < r.bottom && r.top < b.bottom) {
        throw new Error(edge.className + ' lies over ' + window.__c.name(n));
      }
    }
  }`);
const NAMES = `run:(() => {
  const names = [...document.querySelectorAll('.msg-l1 > .who-link')];
  if (!names.length) throw new Error('no name over a text');
  for (const a of names) {
    const ends = a.getBoundingClientRect().bottom - parseFloat(getComputedStyle(a, '::after').bottom);
    const over = ends - a.closest('.msg-main').querySelector('.msg-body').getBoundingClientRect().top;
    if (over > 0.5) throw new Error('the touch area of a name reaches ' + over + ' px into the text');
  }
})()`;
// An answer that is pressed stays where it is, Undo sends nothing, a press on another message sends the first, and a page that is left
// sends what counts down. The countdown runs 50 times as fast, but for the first.
const PRESSED = `(async () => {
  const $ = (s, n = document) => n.querySelector(s);
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  sessionStorage.removeItem('answers');
  const sent = () => (sessionStorage.getItem('answers') || '').split('|').filter(Boolean).join();
  const real = window.fetch;
  window.fetch = (p, o) => {
    if (/api.reply$/.test(p)) sessionStorage.setItem('answers', (sessionStorage.getItem('answers') || '') + '|' + JSON.parse(o.body).body);
    return real(p, o);
  };
  const every = window.setInterval;
  const asks = (word) => until('a row with ' + word, () => [...document.querySelectorAll('.ask')].find((n) => $('.ans-b', n)?.textContent === word));
  const [one, two] = [await asks('3'), await asks('Yes')];
  const pill = () => Number($('#wait-pill').textContent.match(/[0-9]+/)?.[0] ?? 0);
  const before = pill();
  const button = (row, n = 0) => row.querySelectorAll('.ans-b')[n];
  const at = button(one).getBoundingClientRect();
  button(one).focus();
  button(one).click();
  const now = button(one).getBoundingClientRect();
  if (Math.abs(now.left - at.left) > 0.5 || Math.abs(now.top - at.top) > 0.5) throw new Error('the pressed answer moved by ' + (now.left - at.left) + ' and ' + (now.top - at.top) + ' px');
  if (document.activeElement !== button(one)) throw new Error('the pressed answer lost the focus');
  await until('the next second', () => $('.ans-left', one)?.textContent === '4');
  if (document.activeElement !== button(one)) throw new Error('the countdown took the focus');
  $('[data-k="undo"]', one).click();
  if ($('.going', one)) throw new Error('it still counts down after Undo');
  await new Promise((done) => setTimeout(done, 300));
  if (sent()) throw new Error('Undo sent ' + sent());
  window.setInterval = (f, ms) => every(f, ms / 50);
  button(one).click();
  button(two).click();
  await until('both answers', () => sent().split(',').length === 2);
  if (sent() !== 'CHOICE 3,AGREE yes') throw new Error('sent ' + sent());
  await until('two less in the top bar', () => pill() === before - 2);
  window.setInterval = every;
})()`;
const LEFT = `(() => {
  sessionStorage.removeItem('answers');
  const real = window.fetch;
  window.fetch = (p, o) => { if (/api.reply$/.test(p)) sessionStorage.setItem('answers', JSON.parse(o.body).body); return real(p, o); };
  document.querySelector('.ans-b').click();
  if (sessionStorage.getItem('answers')) throw new Error('it was sent before the page was left');
})()`;
// A thread by its key and by its menu, a message by its button: on top once, newest pin first, folded and back, and off again.
const PINS = `(async () => {
  const all = (s) => [...document.querySelectorAll(s)];
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { if (f()) return; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what + ', pinned are ' + pinned());
  };
  const pinned = () => all('#pinlist [role=option]').map((r) => (r.dataset.pin ? 'm' + r.dataset.pin : 't' + r.dataset.id)).join(' ');
  const below = () => all('#threadlist [role=option]').map((r) => 't' + r.dataset.id);
  const key = (name) => document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  await until('the list', () => below().includes('t180'));
  const before = below().join();
  key('p');
  await until('the pinned thread', () => pinned() === 't180' && !below().includes('t180'));
  const button = all('.pin-b').at(-1);
  const m = 'm' + button.dataset.pins;
  button.click();
  await until('the pinned message', () => pinned() === m + ' t180' && button.getAttribute('aria-pressed') === 'true');
  if (all('#threadlist-wrap [role=option][tabindex="0"]').length !== 1) throw new Error('not one row for the Tab key');
  const [message, thread] = all('#pinlist [role=option]');
  if (!message.dataset.pinThread) throw new Error('the row of a pinned message does not say its thread');
  if (thread.getAttribute('aria-current') !== 'true' || getComputedStyle(thread).boxShadow === 'none') throw new Error('the open pinned thread does not look selected');
  // A phone showing a thread has its list out of sight, where nothing takes the focus.
  if (message.checkVisibility()) {
    const arrow = (name) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    message.focus();
    arrow('ArrowDown');
    if (document.activeElement !== thread) throw new Error('the arrow does not go down the pinned rows');
    arrow('ArrowDown');
    if (document.activeElement !== document.querySelector('#threadlist [role=option]')) throw new Error('the arrow does not go on into the list');
    arrow('ArrowUp');
    if (document.activeElement !== thread) throw new Error('the arrow does not come back to the pinned rows');
  }
  document.querySelector('#pin-head').click();
  await until('the folded section', () => pinned() === '' && below().join() === before);
  document.querySelector('#pin-head').click();
  await until('the section again', () => pinned() === m + ' t180');
  document.querySelector('#tv-more').click();
  all('.menu [role=menuitem]').find((n) => n.textContent.startsWith('Unpin')).click();
  await until('the thread in its place', () => pinned() === m && below().join() === before);
})()`;
// What a group is for: written, saved, under its name, in the list and its cards, taken away and offered again.
const ABOUT = `(async () => {
  const $ = (s) => document.querySelector(s);
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { if (f()) return; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const type = (s, text) => { $(s).value = text; $(s).dispatchEvent(new Event('input', { bubbles: true })); };
  const save = () => $('.about-acts button').click();
  if (!$('.about-acts button').disabled) throw new Error('Save is on with nothing changed');
  type('#group-for', 'word '.repeat(31).trim());
  type('#group-says', 'One line of the note that is long enough to need more room than a phone has.\\n'.repeat(5).trim());
  save();
  await until('the description under the name', () => $('.group-for').textContent.startsWith('word word') && $('.about-acts button').disabled);
  if ($('.group-head .slip').getBoundingClientRect().top < $('.group-for').getBoundingClientRect().bottom - 1) throw new Error('the note does not stand under the description');
  const more = $('.slip .toggle-more');
  await until('Show all', () => more.checkVisibility());
  more.click();
  if ($('#group-note').scrollHeight > $('#group-note').clientHeight + 1) throw new Error('the open note is cut');
  more.click();
  type('#group-for', '');
  save();
  await until('the offer to add one', () => $('.group-for a')?.textContent === 'Add a description');
  $('.group-for a').click();
  if (document.activeElement !== $('#group-for')) throw new Error('the offer does not lead to the field');
})()`;
const DELETE_LINE = `run:(() => {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const row = document.querySelector('.set-row.slim').getBoundingClientRect().height;
  if (row > 3.5 * rem) throw new Error('Delete is ' + row / rem + ' rem high at ' + innerWidth);
  if (document.scrollingElement.scrollWidth > innerWidth) throw new Error('the page can be pushed sideways at ' + innerWidth);
})()`;
// The sentence a Yes answers and the words of an option are whole, down to 320 px.
const WHOLE = `(async () => {
  const { state } = await import('/state.js');
  const { loadInbox } = await import('/store.js');
  const ask = (body) => murmurDemo.post(180, 'api-lead', body, { [state.owner]: 'delivered' }, { kind: 'question', at: 1 });
  const branch = 'release_2026_12_rate_limit_headers_';
  const under = 'Shall I merge the rate limit headers into the release branch before the freeze on Friday?';
  ask('The build is green\\n' + under);
  ask('May I merge the rate limit headers into the release branch before the freeze on Friday?');
  ask('Which branch first?\\nCHOICE: ' + branch + 'a | ' + branch + 'b');
  await loadInbox();
  // A row that leaves the list folds to nothing meanwhile.
  const all = () => [...document.querySelectorAll('.ask-said:not([hidden]), .att-t b.whole, .ask .ans-b')].filter((n) => !n.closest('[inert]'));
  for (let i = 0; i < 200 && all().filter((n) => n.textContent.includes(branch) || n.textContent.includes('freeze')).length < 4; i++) {
    await new Promise((done) => setTimeout(done, 25));
  }
  const found = all();
  if (!found.some((n) => n.textContent === under) || !found.some((n) => n.matches('b.whole'))) throw new Error('the sentence a yes answers is not shown');
  for (const n of found) {
    const row = n.closest('.ask').getBoundingClientRect();
    const r = n.getBoundingClientRect();
    if (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1 || r.right > row.right + 0.5 || r.bottom > row.bottom + 0.5) {
      throw new Error('not whole: ' + n.textContent);
    }
  }
})()`;
const SPY = `(() => {
  sessionStorage.removeItem('answers');
  const real = window.fetch;
  window.fetch = (p, o) => { if (/api.reply$/.test(p)) sessionStorage.setItem('answers', 'sent'); return real(p, o); };
})()`;
// Files made in the page, put into its boxes the three ways there are.
const FILES_LONG = 'quarterly-capacity-report-of-the-warehouse-copy-with-all-its-appendices-final-second-review.txt';
const FILES = `run:(() => {
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = await f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const picture = async (name, width, height, hue, type = 'image/png') => {
    const c = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'hsl(' + hue + ' 60% 55%)';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = 'white';
    ctx.fillRect(width / 8, height / 8, width / 3, height / 3);
    return new File([await new Promise((done) => c.toBlob(done, type))], name, { type });
  };
  // The files of a phone: a JPEG with where it was taken in an EXIF block behind its first marker.
  const photo = async () => {
    const jpeg = new Uint8Array(await (await picture('x.jpg', 2400, 1600, 200, 'image/jpeg')).arrayBuffer());
    const tiff = [77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0,
      0, 1, 0, 1, 0, 2, 0, 0, 0, 2, 78, 0, 0, 0, 0, 0, 0, 0];
    const block = [69, 120, 105, 102, 0, 0, ...tiff];
    return new File([jpeg.slice(0, 2), Uint8Array.from([0xff, 0xe1, 0, block.length + 2, ...block]), jpeg.slice(2)], 'photo.jpg', { type: 'image/jpeg' });
  };
  const text = (name, words = 'an invented note') => new File([words], name, { type: 'text/plain' });
  const carrier = (files) => { const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f)); return dt; };
  const box = () => document.querySelector(window.__f.where);
  const choose = (files) => { const input = box().querySelector('input[type=file]'); input.files = carrier(files).files;
    input.dispatchEvent(new Event('change')); };
  const paste = (files) => box().querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: carrier(files), bubbles: true, cancelable: true }));
  const drag = (type, on, files) => { const e = new DragEvent(type, { dataTransfer: carrier(files), bubbles: true, cancelable: true }); on.dispatchEvent(e); return e; };
  const up = (n) => until(n + ' files up', () => document.querySelectorAll(window.__f.where + ' .tray-chip:not(.busy)').length === n);
  const sent = async () => {
    const send = box().querySelector('.send-btn');
    await until('Send', () => !send.disabled);
    send.click();
    return until('the pictures of the message', () => {
      document.querySelector('.tv .msg:last-of-type .files')?.scrollIntoView({ block: 'center', behavior: 'instant' });
      const imgs = [...document.querySelectorAll('.tv .msg:last-of-type .pic img')];
      return imgs.length && imgs.every((i) => i.complete && i.naturalWidth) && imgs;
    });
  };
  const five = async () => { choose(await Promise.all([40, 100, 160, 220, 280].map((hue, i) => picture('chart-' + (i + 1) + '.png', 480, 320, hue)))); await up(5); };
  window.__f = { where: '.tv .dock', until, picture, photo, text, choose, paste, drag, up, sent, five };
})()`;
const filesDo = (body) => [FILES, `run:(async () => { const f = window.__f; ${body} })()`];
const FILES_IN = filesDo(`f.choose([f.text('${FILES_LONG}')]); await f.up(1);
  f.paste([await f.picture('pasted.png', 300, 200, 30)]); await f.up(2);
  const col = document.querySelector('.tv-col');
  f.drag('dragover', col, [f.text('dropped.txt')]);
  if (!document.querySelector('.tv.dropping')) throw new Error('no sign while a file is dragged over the thread');
  const away = f.drag('dragover', document.querySelector('#rail'), [f.text('x.txt')]);
  if (!away.defaultPrevented || document.querySelector('.dropping')) throw new Error('a drop beside the thread is not swallowed');
  if (!f.drag('drop', document.querySelector('#rail'), [f.text('x.txt')]).defaultPrevented) throw new Error('the page would be left');
  f.drag('drop', col, [f.text('dropped.txt')]); await f.up(3);
  f.choose([new File([], 'empty.txt'), f.text('a.txt'), f.text('b.txt'), f.text('c.txt')]); await f.up(5);
  const said = document.querySelector('.tray-said').textContent;
  if (!said.includes('empty.txt is empty') || !said.includes('takes 5 files')) throw new Error('what was left out is not said: ' + said);`);
const FILES_PHOTO = filesDo(`const real = window.fetch; let went = null;
  window.fetch = (p, o) => { if (String(p).includes('api/files?')) went = o.body; return real(p, o); };
  f.choose([await f.photo()]); await f.up(1);
  const bytes = new TextDecoder('latin1').decode(await went.arrayBuffer());
  if (bytes.includes('Exif')) throw new Error('the place went up with the photo');
  const size = await createImageBitmap(went);
  if (size.width !== 2000 || size.height !== 1333) throw new Error('it went up at ' + size.width + ' by ' + size.height);`);
// What may still say where it was taken: every byte that goes up is looked at, and the message is asked about.
const FILES_PLACE = filesDo(`const real = window.fetch; const up = []; let sends = 0;
  window.fetch = (p, o) => { if (String(p).includes('api/files?')) up.push([decodeURIComponent(String(p).split('name=')[1]), o.body]); if (String(p).endsWith('api/send')) sends++; return real(p, o); };
  const read = async (blob) => new TextDecoder('latin1').decode(await blob.arrayBuffer());
  const bin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const u32 = (n) => String.fromCharCode(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
  const made = async (type) => { const c = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
    c.getContext('2d').fillRect(0, 0, 20, 30); return new Uint8Array(await (await new Promise((d) => c.toBlob(d, type))).arrayBuffer()); };
  const jpeg = new Uint8Array(await (await f.photo()).arrayBuffer());
  const webp = await made('image/webp');
  const exif = bin('EXIF' + u32(6) + 'GPSGPS');
  const marked = new Uint8Array([...webp, ...exif]);
  new DataView(marked.buffer).setUint32(4, marked.length - 8, true);
  const png = await made('image/png');
  const ico = bin('\\0\\0\\x01\\0\\x01\\0\\x28\\x1e\\0\\0\\x01\\0\\x20\\0' + u32(png.length) + u32(22));
  f.choose([new File([jpeg], 'IMG_1'), new File([marked], 'still.webp'), new File([ico, png], 'clear.ico', { type: 'image/x-icon' })]); await f.up(3);
  const [a, b, c] = await Promise.all(['IMG_1.jpg', 'still.webp', 'clear.png'].map((n) => {
    const got = up.find(([name]) => name === n);
    if (!got) throw new Error(n + ' did not go up, but ' + up.map(([name]) => name).join(', '));
    return read(got[1]);
  }));
  if (a.includes('Exif') || !a.startsWith('\\xff\\xd8')) throw new Error('a JPEG without an ending went up as it was');
  if (b.includes('GPSGPS') || !b.startsWith('RIFF')) throw new Error('the place went up with the WebP');
  if (c.slice(1, 4) !== 'PNG') throw new Error('a picture with something clear went up as a JPEG');
  const heic = new File([bin('\\0\\0\\0\\x18ftypheic\\0\\0\\0\\0GPSGPS')], 'photo.heic');
  const clip = new File([bin('\\0\\0\\0\\x18ftypqt  \\0\\0\\0\\0GPSGPS')], 'clip.mov', { type: 'video/quicktime' });
  f.choose([heic, clip]); await f.up(5);
  document.querySelector('.tv .dock .send-btn').click();
  const asked = await f.until('the question', () => document.querySelector('[role=alertdialog], .layer.open .dialog'));
  if (!asked.textContent.includes('photo.heic could not be redrawn') || !asked.textContent.includes('clip.mov keeps')) throw new Error('not asked: ' + asked.textContent);
  if (sends) throw new Error('it was sent before the answer');`);
const FILES_FAILED = filesDo(`const real = window.fetch;
  window.fetch = (p, o) => (String(p).includes('api/files?') ? Promise.resolve(new Response(
    JSON.stringify({ error: { code: 'bad_request', message: 'the files are full: 1 GB in all' } }), { status: 400 })) : real(p, o));
  f.choose([f.text('a.txt')]);
  await f.until('the reason', () => document.querySelector('.tray-chip.bad'));
  if (!document.querySelector('.tv .dock .send-btn').disabled) throw new Error('Send is on with a failed file');`);
const FILES_SENT = `await f.five(); f.choose([f.text('${FILES_LONG}')]);
  const said = document.querySelector('.tray-said').textContent;
  if (!said.includes('takes 5 files')) throw new Error('a sixth was taken');
  await f.sent();`;
const FILES_MESSAGE = filesDo(`${FILES_SENT}
  f.choose([f.text('${FILES_LONG}'), await f.picture('one.png', 320, 240, 120)]); await f.up(2); await f.sent();`);
const FILES_WHOLE = filesDo(`${FILES_SENT}
  const first = document.querySelector('.tv .msg:last-of-type .pic');
  const layer = () => document.querySelector('#picture-layer.open');
  const key = (k) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  const title = () => layer().querySelector('h2').textContent;
  first.focus(); first.click();
  await f.until('the picture whole', () => layer()?.querySelector('img').naturalWidth);
  key('ArrowRight');
  if (title() !== 'chart-2.png') throw new Error('the arrow did not step: ' + title());
  key('Escape');
  if (layer() || document.activeElement !== first) throw new Error('Escape did not close it and give the focus back');
  await f.until('it gone', () => !document.querySelector('#picture-layer'));
  first.click();
  await f.until('the picture again', () => layer()?.querySelector('img').naturalWidth);`);
// The other three boxes: New message, a conversation's, and the answer box under a question of Overview that has files itself.
const threeWays = (on) => `await f.up(1); f.paste([await f.picture('pasted.png', 300, 200, 30)]); await f.up(2);
  f.drag('drop', document.querySelector('${on}'), [f.text('dropped.txt')]); await f.up(3);`;
const FILES_COMPOSE = ['press:#new-btn', '#sheet-body textarea', ...filesDo(`f.where = '.dialog.compose'; f.choose([f.text('a.txt')]); ${threeWays('.dialog.compose')}
  // While a message leaves, the window is inert: what is dropped where its box is goes nowhere.
  const parts = [...document.querySelector('#sheet-body').children];
  parts.forEach((n) => { n.inert = true; });
  const at = document.querySelector('#sheet-body textarea').getBoundingClientRect();
  const hit = document.elementFromPoint(at.x + 5, at.y + 5);
  f.drag('drop', hit, [f.text('late.txt')]);
  parts.forEach((n) => { n.inert = false; });
  if (!hit.closest('.dialog.compose') || document.querySelectorAll('.dialog.compose .tray-chip').length !== 3) throw new Error('an inert window took a file');`)];
const FILES_TALK = ['.replies', 'press:.replies', '#conv-col .msg', ...filesDo(`f.where = '#tv-conv .dock'; f.choose([f.text('a.txt')]); ${threeWays('#tv-conv')}
  if (document.querySelector('.tv .dock .tray-chip')) throw new Error('the thread took a file of the conversation');`)];
const FILES_ANSWER = filesDo(`const file = async (given) => (await (await fetch('/api/files?name=' + given.name, { method: 'POST', body: given })).json()).file;
  const files = [await file(await f.picture('before.png', 320, 240, 90)), await file(f.text('notes.txt'))];
  const { loadInbox } = await import('/store.js');
  // The oldest one: only so many questions stand on Overview.
  murmurDemo.post(180, 'reviewer', 'Which of these?', { sam: 'delivered' }, { kind: 'question', at: 1 }).files = files;
  await loadInbox();
  const row = await f.until('the question', () => [...document.querySelectorAll('.ask')].find((n) => n.textContent.includes('Which of these?')));
  row.querySelector('[aria-expanded]').click();
  await f.until('its files', () => document.querySelector('.ans-q .pic img')?.naturalWidth && document.querySelector('.ans-q .file-chip'));
  f.where = '.ans'; f.choose([f.text('a.txt')]); ${threeWays('.ans')}`);
// The narrowest phone: nothing of the files can be pushed sideways.
const FILES_NARROW = ['size:320', ...filesDo(`${FILES_SENT} f.choose([f.text('${FILES_LONG}'), await f.photo()]); await f.up(2);
  for (const s of document.querySelectorAll('.tv-scroll, .dock, .msg, .tray, body')) {
    if (s.scrollWidth > s.clientWidth) throw new Error(s.className + ' can be pushed ' + (s.scrollWidth - s.clientWidth) + ' px sideways');
  }`)];
// A question and what its session sent just before it: one card, in the demo's own pair and in one that arrives.
const JOINED = (path) => `go:(async () => {
  const { conversation, thread } = await import('/links.js');
  // Only the small ones are read: some threads of the demo hold hundreds of messages.
  for (const t of (await (await fetch('/api/threads?limit=200')).json()).filter((x) => x.messages < 10)) {
    const { messages } = await (await fetch('/api/thread?full=1&threadId=' + t.threadId)).json();
    const q = messages.find((m) => m.joins);
    // An address to load has no slash in front.
    if (q) return (${path})(q, messages.find((m) => !m.inReplyTo).id).slice(1);
  }
  throw new Error('the demo holds no question with a message in it');
})()`;
const JOINED_TALK = JOINED('(q, root) => conversation(q.threadId, root)');
const ONE_CARD = `run:(() => {
  const fold = document.querySelector('#conv-col details.msg-before');
  if (document.querySelector('#conv-col article#' + fold.id)) throw new Error('what was sent before has a card too');
  if (!fold.querySelector('summary').textContent.startsWith('Sent just before: Dropped.')) throw new Error('the line does not say it');
  for (const s of document.querySelectorAll('.tv-scroll, .msg, body')) if (s.scrollWidth > s.clientWidth + 1) throw new Error(s.className + ' is pushed sideways');
})()`;
const ARRIVES = `(async () => {
  const until = async (what, f) => {
    for (let i = 0; i < 200; i++) { const got = f(); if (got) return got; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error('it never came: ' + what);
  };
  const { state } = await import('/state.js');
  const { conversation } = await import('/links.js');
  const root = murmurDemo.post(180, 'api-lead', 'Rate limits: the headers are ready.', { [state.owner]: 'acknowledged' });
  const mine = murmurDemo.post(180, state.owner, 'Go on.', { 'api-lead': 'acknowledged' }, { inReplyTo: root.id });
  const did = murmurDemo.post(180, 'api-lead', 'Merged.\\nThe build is green.', { [state.owner]: 'delivered' }, { inReplyTo: mine.id, kind: 'answer' });
  const ask = (at) => {
    did.deliveries[0].state = 'acknowledged';
    // Overview shows its oldest questions.
    return murmurDemo.post(180, 'api-lead', 'Shall I tag it?', { [state.owner]: 'delivered' }, { inReplyTo: mine.id, kind: 'question', joins: did.id, at });
  };
  return { until, root, did, ask, conversation };
})()`;
// The conversation is open and the box holds words when the question comes.
const LIVE = `run:(async () => {
  const a = await ${ARRIVES};
  const { chatTo } = await import('/jump.js');
  chatTo(a.conversation(180, a.root.id), { conv: true });
  const card = await a.until('the card', () => document.querySelector('#conv-col article#c-' + a.did.id));
  const box = await a.until('the box', () => document.querySelector('#tv-conv textarea'));
  box.focus();
  box.value = 'half a sentence';
  a.ask();
  await a.until('the fold', () => document.querySelector('#conv-col details#c-' + a.did.id));
  if (card.isConnected) throw new Error('the card did not fold in');
  if (document.activeElement !== box || box.value !== 'half a sentence') throw new Error('the box lost the focus or its words');
})()`;
// The question is closed unread: what it held gets its card back, and the box keeps the focus and the words.
const GIVEN_BACK = (box_) => `run:(async () => {
  const a = await ${ARRIVES};
  const { chatTo } = await import('/jump.js');
  const q = a.ask();
  const later = Array.from({ length: 12 }, (_, n) => murmurDemo.post(180, 'api-lead', 'Step ' + n + ' is done.', {}, { inReplyTo: a.root.id }));
  chatTo(a.conversation(180, a.root.id), { conv: true });
  const fold = await a.until('the fold', () => document.querySelector('#conv-col details#c-' + a.did.id));
  fold.open = true;
  const box = await a.until('the box', () => document.querySelector('#tv-conv textarea'));
  const whom = () => [...document.querySelectorAll('#tv-conv .dock *')].find((n) => !n.children.length && n.textContent.startsWith('Replying to'))?.textContent ?? '';
  await a.until('the box on the question', () => whom().endsWith('m' + q.id));
  ${box_ === 'chosen' ? "(await import('/state.js')).state.thread.conv.dock.reply(a.root);" : ''}
  const before = whom();
  box.focus();
  box.value = '${box_ === 'typed' ? 'half a sentence' : ''}';
  const read = await a.until('a later card', () => document.querySelector('#conv-col #c-' + later[3].id));
  // Rows out of sight have a guessed height until they are drawn: scrolls there until they have theirs.
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  for (let i = 0; i < 8; i++) await frame(); // the conversation is still going to where it lands
  for (let i = 0; i < 4; i++) { read.scrollIntoView(); await frame(); }
  const scroll = read.closest('.conv-scroll');
  scroll.style.overflowAnchor = 'none'; // as in a browser that does not hold the place itself
  const top = read.getBoundingClientRect().top;
  const was = scroll.scrollTop;
  a.did.deliveries[0].state = 'delivered';
  q.deliveries[0].state = 'acknowledged';
  delete q.joins;
  murmurDemo.change(q);
  await a.until('its card', () => document.querySelector('#conv-col article#c-' + a.did.id + '.waiting'));
  for (let i = 0; i < 8; i++) await frame(); // the new card gets its height
  if (fold.isConnected) throw new Error('the fold stayed');
  if (Math.abs(read.getBoundingClientRect().top - top) > 1) throw new Error('what was being read moved');
  if (document.activeElement !== box || box.value !== '${box_ === 'typed' ? 'half a sentence' : ''}') throw new Error('the box lost the focus or its words');
  if (${box_ === 'untouched' ? 'whom() === before' : 'whom() !== before'}) throw new Error('the box says ' + whom() + ' after ' + before);
})()`;
// Pinned, then taken in: the Pinned row opens the fold, and the pin comes off there.
const PINNED_FOLD = `run:(async () => {
  const a = await ${ARRIVES};
  const { pinMessage } = await import('/pins.js');
  await pinMessage(a.did.id);
  a.ask();
  const row = await a.until('the pinned row', () => document.querySelector('#pinlist [data-pin="' + a.did.id + '"]'));
  row.click();
  const fold = await a.until('the open fold', () => document.querySelector('#conv-col details#c-' + a.did.id + '[open]'));
  const button = await a.until('its pin', () => fold.querySelector('.pin-b:not([hidden])'));
  button.focus();
  button.click();
  await a.until('the pin off', () => button.hidden);
  if (button.offsetParent) throw new Error('the button still shows');
  if (document.activeElement !== fold.querySelector('summary')) throw new Error('the focus is on ' + document.activeElement.tagName);
})()`;
const JOINED_OVERVIEW = `run:(async () => {
  const a = await ${ARRIVES};
  a.ask(1);
  const { loadInbox } = await import('/store.js');
  await loadInbox();
  const row = await a.until('the question', () => [...document.querySelectorAll('.ask')].find((n) => n.textContent.includes('Shall I tag it?')));
  if ([...document.querySelectorAll('.ask')].some((n) => n.textContent.includes('Merged.'))) throw new Error('two rows stand');
  row.querySelector('[aria-expanded]').click();
  const link = await a.until('the link', () => [...row.querySelectorAll('.ans-q a')].find((n) => n.textContent === 'Sent just before'));
  if (!link.pathname.endsWith('/chat/t180/m' + a.did.id)) throw new Error('it leads to ' + link.pathname);
})()`;
const SEARCH = `(() => {
  const box = document.querySelector('.en-list input[type=search]');
  box.value = 'theme';
  box.dispatchEvent(new Event('input', { bubbles: true }));
})()`;
// With Entire's answer held back the page stands: rail, tabs, head and skeleton, and nothing is claimed.
const HELD = `(() => {
  for (const [what, selector] of [['the rail entry', '.rail .r-entire'], ['the tab', '.en-head [role=tab]'], ['Refresh', '.en-head button'], ['the search', '.en-list input']]) {
    if (!document.querySelector(selector)) throw new Error(what + ' is missing while the answer is held back');
  }
  if (document.querySelector('.en-list').textContent.includes('Nothing needs you')) throw new Error('it says that nothing needs you before it knows');
})()`;
// Beside the list a wide screen says what to do; a narrow one shows the list alone.
const NONE_PICKED = `(() => {
  const shown = !!document.querySelector('.en-review .empty')?.checkVisibility();
  if (shown !== (innerWidth >= 1280)) throw new Error('No review selected is ' + (shown ? 'there' : 'missing') + ' at ' + innerWidth);
})()`;
// Before the first search: the repositories, each closed, where a search would send its words, and a hint that is not cut.
const FIRST_SEARCH = (want, online) => `(() => {
  const said = document.querySelector('.en-mems .en-egress').textContent;
  if (!said.startsWith('${want}')) throw new Error('it says: ' + said);
  const rows = [...document.querySelectorAll('.en-mems .en-one')];
  const times = rows.map((n) => Date.parse(n.querySelector('time')?.dateTime));
  if (rows.length !== 5 + ${online} || times.slice(0, 5).some((t, i) => !t || t > times[i - 1]) || times.slice(5).some((t) => t)) {
    throw new Error('not the one worked in last first: ' + JSON.stringify(times));
  }
  if (document.querySelector('.en-mem, .en-mems [aria-expanded="true"]')) throw new Error('one is open');
  if (!!document.querySelector('.en-only') !== ${online} > 0) throw new Error('Only online is wrong');
  const box = document.querySelector('.en-mems input[type=search]');
  const css = getComputedStyle(box);
  const pen = document.createElement('canvas').getContext('2d');
  pen.font = css.font;
  const [needs, has] = [pen.measureText(box.placeholder).width, box.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)];
  // The letters of another computer may be wider.
  if (needs > has * 0.85) throw new Error('the hint is cut: ' + Math.round(needs) + ' px in ' + Math.round(has));
})()`;
const MEM = (n) => `.en-mem[data-id$="${String(n).padStart(6, '0')}"]`;
// Opens a repository of the list, and waits for what is in it.
const OPEN_REPO = (name, shows = '.en-mem') => [`press:[data-k="open:ada/${name}"]`, `.en-one[aria-label="ada/${name}"] ${shows}`];
// Which stand open, and how many memories in each.
const OPEN_REPOS = (want) => `run:(async () => {
  const open = () => [...document.querySelectorAll('.en-one:has([aria-expanded="true"])')].map((n) => n.ariaLabel + ' ' + n.querySelectorAll('.en-mem').length).join();
  for (let i = 0; i < 200 && open() !== '${want}'; i++) await new Promise((next) => setTimeout(next, 25));
  if (open() !== '${want}') throw new Error('open are: ' + open());
  const wide = [...document.querySelectorAll('main, .en-list')].find((n) => n.scrollWidth > n.clientWidth);
  if (wide) throw new Error(wide.className + ' can be pushed sideways at ' + innerWidth);
})()`;
// The list asks for no memory and no review.
const LIST_ALONE = `run:(() => {
  const entire = window.__asked.filter((u) => u.includes('api/entire/')).map((u) => u.split('/').pop());
  if (entire.join() !== 'repositories') throw new Error('this page asks ' + entire.join(', '));
})()`;
// The group of those without memories here: closed, or open with one that is here and one that is only online. The count on top is without it.
const NONE_HERE = (open) => `run:(async () => {
  const group = () => document.querySelector('.en-rest');
  const names = () => [...(group()?.querySelectorAll('.en-only, .en-name') ?? [])].map((n) => n.textContent).join();
  const want = ${open ? "'sundial,Only online,ropewalk'" : "''"};
  for (let i = 0; i < 200 && !(group() && names() === want); i++) await new Promise((next) => setTimeout(next, 25));
  const says = [group()?.querySelector('h2').textContent, group()?.querySelector('h2 button').ariaExpanded, names(), document.querySelector('.en-found .num').textContent];
  if (says.join(' | ') !== ['No memories on this computer 2', '${String(open)}', want, '7 repositories'].join(' | ')) throw new Error('the group says: ' + says.join(' | '));
  if (group().scrollWidth > group().clientWidth) throw new Error('the group can be pushed sideways at ' + innerWidth);
  group().scrollIntoView({ block: 'end' });
})()`;
// The way from an opened repository to more of it.
const MORE_OF = `go:Promise.resolve(document.querySelector('[data-k="more:ada/harbor"]').getAttribute('href').replace(/^\\//, ''))`;
const ONE_REPO = `run:(async () => {
  for (let i = 0; i < 200 && !document.querySelector('.en-mem'); i++) await new Promise((next) => setTimeout(next, 25));
  const [rows, heads] = ['.en-mem', '.en-repo'].map((n) => document.querySelectorAll('.en-mems ' + n).length);
  const chosen = document.querySelector('.en-mems .en-menu').textContent;
  if (rows !== 5 || heads || chosen !== 'harbor') throw new Error('more of harbor: ' + [rows, heads, chosen].join());
})()`;
// Later answers bring ten newer ones: they go in above, and the opened row stays where it is read, also when it is no longer among them.
const STAYS_PUT = (n) => `run:(async () => {
  const { redraw } = await import('/state.js');
  const row = () => document.querySelector('${MEM(n)}');
  const top = row().getBoundingClientRect().top;
  const real = window.fetch;
  window.fetch = async (url, o) => {
    const answer = await real(url, o);
    if (!String(url).includes('api/entire/memories?')) return answer;
    const got = await answer.json();
    const newer = Array.from({ length: 10 }, (_, i) => ({ ...got.value.rows[0], id: 'fact:' + String(900 + i).padStart(24, '0'), at: Date.now() }));
    got.value.rows = [...newer, ...got.value.rows.filter((r) => !r.id.endsWith('${String(n).padStart(6, '0')}'))];
    return { ok: true, status: 200, json: async () => ({ ...got, at: Date.now() }) };
  };
  redraw('entire', 'memories');
  for (let i = 0; i < 200 && !document.querySelector('${MEM(900)}'); i++) await new Promise((next) => setTimeout(next, 25));
  if (!document.querySelector('${MEM(900)}')) throw new Error('the newer ones never came');
  if (!row()?.querySelector('[aria-expanded="true"]')) throw new Error('the opened row is gone');
  const moved = row().getBoundingClientRect().top - top;
  if (Math.abs(moved) > 1) throw new Error('the opened row moved by ' + Math.round(moved) + ' px');
})()`;
// Every five seconds the page asks again. A row that says the same stays, or a press on it would be lost.
const SAME_ROWS = `run:(async () => {
  const { redraw, state } = await import('/state.js');
  const row = document.querySelector('.mach');
  for (const m of state.health.machines) m.heardAt += 50;
  redraw('health');
  if (!row.isConnected) throw new Error('the machines are drawn anew though they say the same');
})()`;
// The server answers that a session went from working to idle or back, and the page draws it.
const changes = (part) => `void import('/api.js').then(async ({ api }) => {
  const { redraw, state } = await import('/state.js');
  await api('/api/status');
  const p = state.peers.find((x) => ['busy', 'idle'].includes(x.presence));
  p.presence = p.presence === 'busy' ? 'idle' : 'busy';
  redraw('${part}', state.thread?.messages.find((m) => window.__pressed.closest('#m-' + m.id + ', #c-' + m.id)));
})`;
// A project that keeps its checkpoints here has many of them, and nothing is wrong with it.
const KEPT_HERE = `(() => {
  const own = [...document.querySelectorAll('.en-agents tbody')].find((t) => t.textContent.includes('docs-site')).textContent;
  if (!own.includes('kept here') || own.includes('Needs a look')) throw new Error('docs-site says: ' + own);
})()`;
const NOT_SET_UP = `(() => {
  const own = [...document.querySelectorAll('.en-agents tbody')].find((t) => t.textContent.includes('sandbox'));
  const waits = own.querySelector('[data-l="Waiting"]').textContent;
  if (waits !== '-' || !own.textContent.includes('Entire is not set up in this project.')) throw new Error('sandbox says: ' + own.textContent);
})()`;
const MANY = `(() => {
  const n = document.querySelectorAll('.en-row').length;
  if (n !== 63) throw new Error(n + ' rows, not 63');
})()`;
const BACK = `(async () => {
  for (let i = 0; i < 200 && document.querySelector('.en-open'); i++) await new Promise((done) => setTimeout(done, 25));
  if (document.querySelector('.en-open') || !document.querySelector('.en-list').checkVisibility()) throw new Error('Back does not give the list again');
})()`;
// What stands above the reviews, or in the heading of a group; and at every width nothing can be pushed sideways.
const SAYS_ABOVE = (want, where = '.en-top') => `run:(async () => {
  const said = () => document.querySelector('${where}').textContent;
  for (let i = 0; i < 200 && !said().includes('${want}'); i++) await new Promise((next) => setTimeout(next, 25));
  if (!said().includes('${want}')) throw new Error('it says: ' + said());
  const wide = [...document.querySelectorAll('main, .en-list, .en-agents')].find((n) => n.scrollWidth > n.clientWidth);
  if (wide) throw new Error(wide.className + ' can be pushed sideways at ' + innerWidth);
})()`;
const OPEN_GROUP = (id) => [`press:[data-k="g:${id}"]`, `[data-k="g:${id}"][aria-expanded="true"]`];
const NOT_LOOKED = (n) => SAYS_ABOVE('Not looked at yet: ' + n + ' in the closed groups. Open a group to look.');
const MERGED = `(async () => {
  for (let i = 0; i < 200 && !document.querySelector('.en-review .en-stop'); i++) await new Promise((done) => setTimeout(done, 25));
  const review = document.querySelector('.en-review');
  if (!review.textContent.includes('This review is merged.')) throw new Error('it does not say that it is merged');
  if (review.querySelector('[aria-label=Gates]')) throw new Error('a merged review shows gates');
})()`;
const EXCEPT = `(() => {
  const said = document.querySelector('.en-except').textContent;
  if (said !== 'Nothing needs you, except 2 dependency updates that wait for your approval') throw new Error('it says: ' + said);
})()`;
// Waits in the page; `post` counts what was sent to decide.
const ACTS = `const until = async (what, find) => { for (let i = 0; i < 200; i++) { const got = find(); if (got) return got;
    await new Promise((done) => setTimeout(done, 25)); } throw new Error('never: ' + what); };
  const later = (ms) => new Promise((done) => setTimeout(done, ms));
  const button = (what) => until(what, () => document.querySelector('.en-review [data-k="do:' + what + '"]:not([disabled])'));
  const open = () => document.querySelector('#confirm-layer.open');
  const tap = (node) => { node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); node.click(); };
  // The clock stands still between the two: on a busy computer 100 ms can become the 400 after which a second press counts.
  const twice = async (first, second) => { const clock = Date.now; const now = clock(); Date.now = () => now; first(); await later(100); second(); Date.now = clock; };
  let sent = 0;
  const real = window.fetch;
  window.fetch = (to, o) => { if (String(to).includes('entire/act')) sent++; return real(to, o); };`;
const act = (body) => 'run:(async () => { ' + ACTS + body + ' })()';
// The window's button after its first 400 ms.
const AGREE = `await until('the window', open); await later(450); document.querySelector('#confirm-ok').click();`;
const decides = (what, says) => act(`(await button('${what}')).click(); ${AGREE}
  await until('the line', () => document.querySelector('.en-said')?.textContent.includes(${JSON.stringify('SAYS')}));`.replace('SAYS', says));
// Everything the window says and both buttons are on screen without scrolling.
const IN_VIEW = act(`await until('the window', open); await later(400);
  for (const n of document.querySelectorAll('#confirm-title, .en-win > *, #confirm-cancel, #confirm-ok')) {
    const r = n.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) throw new Error('off screen: ' + n.textContent);
  }`);
const TWICE = act(`for (const what of ['approve', 'request_changes']) {
    const b = await button(what); await twice(() => tap(b), () => tap(b)); await later(450);
    if (open()) { document.querySelector('#confirm-cancel').click(); await later(300); }
  }
  const answer = await until('Answer', () => document.querySelector('.en-review [data-k^="answer:"]'));
  await twice(() => tap(answer), () => tap(document.querySelector('.en-review [data-k^="resolve:"]')));
  await later(300);
  if (sent) throw new Error('a double press sent ' + sent);
  (await button('approve')).click(); await until('the window', open); await later(450);
  const ok = document.querySelector('#confirm-ok'); tap(ok); tap(ok); await later(300);
  if (sent !== 1) throw new Error('the window sent ' + sent);`);
// The head moves while the window is open: what is sent as seen is the one the window was opened on.
const SEEN = act(`(await button('approve')).click(); await until('the window', open);
  const fetched = window.fetch; const posted = [];
  window.fetch = async (to, o) => {
    if (String(to).includes('entire/act')) posted.push(JSON.parse(o.body));
    const res = await fetched(to, o);
    if (!String(to).includes('entire/review?')) return res;
    const got = await res.json(); got.value.head = 'f'.repeat(40);
    return { ok: res.ok, status: res.status, json: async () => got };
  };
  document.querySelector('.en-head button').click();
  await until('the new head', () => document.querySelector('.en-review .en-line code')?.textContent === 'fffffff');
  ${AGREE}
  await until('the decision', () => posted.length);
  if (!posted[0].seen.head.startsWith('ed5bebe')) throw new Error('sent as seen: ' + posted[0].seen.head);`);
const OFF = act(`(await button('approve')).click(); ${AGREE}
  await later(300);
  if (document.querySelector('.en-review [data-k="do:approve"]:not([disabled])')) throw new Error('a button works with no answer yet');`);
const ONLY = act(`await button('merge');
  const got = [...document.querySelectorAll('.en-review [data-k^="do:"]')].map((b) => b.dataset.k.slice(3)).join();
  if (got !== 'request_changes,merge') throw new Error('the buttons are ' + got);`);
const AT = (path) => 'entire/review/ada/' + path;
const WINDOWS = [['approve', 'harbor/83', 'approve'], ['request', 'harbor/83', 'request_changes'], ['merge', 'harbor/61', 'merge'], ['ready', 'shop-api/40', 'ready']];
const DECIDING = [
  ...WINDOWS.map(([name, path, what]) => ['entire-win-' + name, AT(path), '.en-acts', ['press:[data-k="do:' + what + '"]', IN_VIEW]]),
  ['entire-win-withdraw', AT('harbor/83'), '.en-acts', [decides('approve', 'Approved.'), act(`(await button('withdraw')).click();`), IN_VIEW]],
  ['entire-approved', AT('harbor/83'), '.en-acts', [decides('approve', 'Approved. web-builder was told.')]],
  ['entire-merged-now', AT('harbor/61'), '.en-acts', [decides('merge', 'Merged into release/2.4.'), act(`await until('it to leave the list',
    () => !document.querySelector('[data-k="r:ada/harbor/61"]'));`)]],
  ['entire-moved', AT('web-app/52'), '.en-acts', [decides('approve', 'The branch moved to 1a2b3c4 since you looked. Nothing was decided.')]],
  ['entire-unsure', AT('web-app/71'), '.en-acts', [decides('approve', 'Entire has not answered. It may have done it.')]],
  ['entire-off', AT('shop-api/90'), '.en-acts', [OFF]],
  ['entire-answer', AT('harbor/83'), '.en-acts', ['press:.en-review [data-k^="answer:"]', '.en-why input']],
  ['entire-twice', AT('harbor/83'), '.en-acts', [TWICE]],
  ['entire-only', AT('web-app/84'), '.en-acts', [ONLY]],
  ['entire-seen', AT('harbor/83'), '.en-acts', [SEEN]],
];
// The memories and agents of the Entire page. A row is named by the end of its memory's id.
const openMem = (n) => [`press:${MEM(n)} .en-mem-text`, `${MEM(n)} .en-links, ${MEM(n)} .en-acts, ${MEM(n)} .en-chain`];
const SAID = (n, text) => `run:(async () => {
  const line = () => document.querySelector(${JSON.stringify(MEM(n) + ' .en-said')})?.textContent ?? '';
  for (let i = 0; i < 200 && !line().startsWith(${JSON.stringify(text)}); i++) await new Promise((done) => setTimeout(done, 25));
  if (!line().startsWith(${JSON.stringify(text)})) throw new Error('it says: ' + line());
})()`;
const ONE_KEEP = `run:(async () => {
  const sent = [];
  const fetched = window.fetch;
  window.fetch = (url, o) => { if (String(url).includes('api/entire/act')) sent.push(o.body); return fetched(url, o); };
  const keep = document.querySelector('.en-acts button');
  keep.click();
  keep.click();
  await new Promise((done) => setTimeout(done, 200));
  if (sent.length !== 1) throw new Error(sent.length + ' requests for a double press');
})()`;
const ALL = 'entire/memories?q=a&all=1';
const FOCUSED = (selector) => `run:(() => {
  if (!document.activeElement.matches(${JSON.stringify(selector)})) throw new Error('focus is on ' + document.activeElement.outerHTML.slice(0, 80));
})()`;
const BACK_SHUTS = `run:(async () => {
  const sent = [];
  const fetched = window.fetch;
  window.fetch = (url, o) => { if (String(url).includes('api/entire/act')) sent.push(o.body); return fetched(url, o); };
  dispatchEvent(new PopStateEvent('popstate'));
  await new Promise((done) => setTimeout(done, 500));
  if (document.getElementById('confirm-layer').classList.contains('open')) throw new Error('the window stayed');
  if (sent.length) throw new Error('Back sent it');
})()`;
const TYPE = (text) => `run:(() => {
  const field = document.getElementById('en-new');
  field.value = ${JSON.stringify(text)};
  field.dispatchEvent(new Event('input'));
  document.getElementById('confirm-cancel').click();
})()`;
const KEPT_TEXT = (text) => `run:(() => {
  const got = document.getElementById('en-new').value;
  if (got !== ${JSON.stringify(text)}) throw new Error('the field holds: ' + got);
  if (document.getElementById('confirm-ok').disabled) throw new Error('Replace is off for a changed text');
})()`;
const ELSEWHERE = `run:(() => {
  document.querySelector('.en-acts button').click();
  document.querySelector('.en-mems input[type=search]').focus();
})()`;
const HIGH = (selector) => `run:(() => {
  const low = [...document.querySelectorAll(${JSON.stringify(selector)})].map((b) => [b.textContent, b.getBoundingClientRect().height])
    .filter(([, height]) => height < 43.9);
  if (!document.querySelector(${JSON.stringify(selector)}) || low.length) throw new Error('too low to tap: ' + JSON.stringify(low));
})()`;
// Every address the page asks, noted before the demo puts its own fetch in place.
// The client of every session is said, with a display name or without: in a row under the name, on a card in the same facts as on every other.
const SAME_FACTS = `run:(async () => {
  const at = (sel, name) => [...document.querySelectorAll(sel)].find((n) => n.querySelector('.who-name')?.textContent === name);
  const under = (sel, name) => at(sel, name)?.querySelector('.who small')?.textContent;
  const is = (what, said, wanted) => { if (said !== wanted) throw new Error(what + ' says ' + said + ', not ' + wanted); };
  is('a row without a display name', under('.tbl tbody tr', 'schema-check'), 'Claude Code');
  is('a row whose display name is its handle', under('.tbl tbody tr', 'web-builder'), 'Claude Code');
  is('a row with another display name', under('.tbl tbody tr', 'API reviewer'), 'Hummin \\u00b7 reviewer');
  const shown = [...at('.tbl tbody tr', 'schema-check').querySelectorAll('.who small')].filter((n) => n.offsetHeight).length;
  if (shown !== 1) throw new Error(shown + ' lines under a name in the table');
  [...document.querySelectorAll('[role=radio]')].find((n) => n.textContent === 'Cards').click();
  for (let i = 0; i < 200 && !document.querySelector('.card-box'); i++) await new Promise((next) => setTimeout(next, 25));
  is('a card whose display name is its handle', under('.card-box', 'web-builder'), undefined);
  is('a card with another display name', under('.card-box', 'API reviewer'), 'reviewer');
  const cards = [...document.querySelectorAll('.card-box')];
  if (cards.length < 5) throw new Error('only ' + cards.length + ' cards');
  for (const card of cards) {
    is('the card of ' + card.querySelector('.who-name').textContent, [...card.querySelectorAll('dt')].map((n) => n.textContent).join(), 'Client,Machine,Folder,Groups,Unanswered,Compacted');
    const drop = (c) => Math.round(c.querySelector('dt').getBoundingClientRect().top - c.getBoundingClientRect().top);
    is('where the facts begin on ' + card.querySelector('.who-name').textContent, drop(card), drop(cards[0]));
  }
})()`;
const NOTED = `window.__asked = [];
  let real = window.fetch;
  Object.defineProperty(window, 'fetch', { configurable: true, get: () => real,
    set: (next) => { real = (url, o) => { window.__asked.push(String(url)); return next(url, o); }; } });`;
const UNASKED = `run:(() => {
  if (!window.__asked.length) throw new Error('nothing was noted');
  const entire = window.__asked.filter((u) => u.includes('api/entire'));
  if (entire.length) throw new Error('this page asks ' + entire.join(', '));
})()`;
const AGAIN_BACK = `run:(async () => {
  const box = () => document.querySelector('.en-mems input[type=search]');
  const until = async (what, done) => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((next) => setTimeout(next, 25));
    if (!done()) throw new Error(what);
  };
  const ask = (words) => { box().value = words; box().form.requestSubmit(); };
  const found = () => [...document.querySelectorAll('.en-mem-text')].map((n) => n.textContent).join('|');
  ask('tide');
  await until('no tides', () => found().includes('Tide'));
  ask('berths');
  await until('no berths', () => found().startsWith('Berths'));
  history.back();
  await until('Back does not bring the search before it: ' + box().value + ' ' + found(), () => box().value === 'tide' && found().startsWith('Tide'));
})()`;
const MEMORY_STATES = [
  ['entire-mem-back', 'entire/memories', '.en-mems input', [AGAIN_BACK]],
  ['entire-mem-review', 'entire/review/ada/harbor/83', '.en-review .en-mem', ['press:.en-review .en-mem-text', '.en-review .en-mem .en-acts']],
  // A decision on a memory and one on the review it stands in: each keeps its own line, and both survive a change of page.
  ['entire-both', 'entire/review/ada/harbor/83', '.en-review .en-mem', ['press:.en-review .en-mem-text', `press:.en-review ${MEM(1)} [data-k^="retract:"]`,
    '#confirm-layer.open .en-old', act(AGREE), SAID(1, 'Retracted'), decides('approve', 'Approved.'), SAID(1, 'Retracted'),
    'go:Promise.resolve("entire/memories")', '.en-mems input', 'go:Promise.resolve("entire/review/ada/harbor/83")',
    '.en-review [data-k="do:withdraw"]', 'press:.en-review .en-mem-text', '.en-review .en-mem .badge']],
  // The window reads the reviews this tab has loaded, and asks for none.
  ['entire-mem-commit', 'entire', '.en-row', [`go:Promise.resolve('${ALL}')`, '.en-mem', ...openMem(1), `press:${MEM(1)} .en-links button`, '.layer.open .en-kept a']],
  ['entire-mem-session', 'entire', '.en-row', ['init:' + NOTED, 'go:Promise.resolve("session/web-builder")', '.en-kept a', 'run:new Promise((done) => setTimeout(done, 600))', UNASKED], '.en-kept'],
  ['entire-mem-start', 'entire/memories', '.en-one', ['init:' + NOTED, 'go:Promise.resolve("entire/memories")', '.en-one', LIST_ALONE]],
  ['entire-mem-opening', 'entire/memories?demo=opening', '.en-one', [...OPEN_REPO('harbor', '.sk-row'), OPEN_REPOS('ada/harbor 0')]],
  ['entire-mem-opening-small', 'entire/memories?demo=opening', '.en-one', ['size:320', ...OPEN_REPO('harbor', '.sk-row'), OPEN_REPOS('ada/harbor 0')]],
  ['entire-mem-opened', 'entire/memories', '.en-one', [...OPEN_REPO('harbor'), ...OPEN_REPO('docs-site'), OPEN_REPOS('ada/harbor 3,ada/docs-site 2'),
    'press:[data-k="open:ada/harbor"]', OPEN_REPOS('ada/docs-site 2'), ...OPEN_REPO('harbor')]],
  ['entire-mem-opened-small', 'entire/memories', '.en-one', ['size:320', ...OPEN_REPO('harbor'), OPEN_REPOS('ada/harbor 3')]],
  ['entire-mem-not-opened', 'entire/memories?demo=failed', '.en-one', [...OPEN_REPO('harbor'), ...OPEN_REPO('web-app', '.en-wrong'), 'press:.en-wrong summary', '.en-wrong[open] p',
    OPEN_REPOS('ada/harbor 3,ada/web-app 2')]],
  ['entire-mem-not-opened-small', 'entire/memories?demo=failed', '.en-one', ['size:320', ...OPEN_REPO('web-app', '.en-wrong'), 'press:.en-wrong summary', '.en-wrong[open] p',
    OPEN_REPOS('ada/web-app 2')]],
  ['entire-mem-without', 'entire/memories', '.en-one', [NONE_HERE(false)]],
  ['entire-mem-without-small', 'entire/memories', '.en-one', ['size:320', NONE_HERE(false)]],
  ['entire-mem-without-open', 'entire/memories', '.en-one', ['init:' + NOTED, 'go:Promise.resolve("entire/memories")', '.en-rest', 'press:[data-k="none"]', NONE_HERE(true), LIST_ALONE,
    ...OPEN_REPO('sundial', '.en-note'), 'reload:', NONE_HERE(true), OPEN_REPOS('ada/sundial 0'), 'press:[data-k="none"]', NONE_HERE(false), OPEN_REPOS(''),
    'press:[data-k="none"]', NONE_HERE(true)]],
  ['entire-mem-without-open-small', 'entire/memories', '.en-one', ['size:320', 'press:[data-k="none"]', NONE_HERE(true)]],
  // Back and a reload find open what was open.
  ['entire-mem-more-of', 'entire/memories', '.en-one', [...OPEN_REPO('harbor'), MORE_OF, ONE_REPO, 'run:history.back()', OPEN_REPOS('ada/harbor 3'),
    'reload:', OPEN_REPOS('ada/harbor 3')]],
  ['entire-mem-later', 'entire/memories?demo=asking', '.en-one', [...OPEN_REPO('harbor'), ...openMem(3), STAYS_PUT(3)]],
  ['entire-mem-empty', 'entire/memories?demo=none', '.en-one', OPEN_REPO('harbor', '.en-note')],
  ['entire-mem-found', ALL, '.en-mem', []],
  ['entire-mem-open', ALL, '.en-mem', openMem(1)],
  ['entire-mem-chain', ALL, '.en-mem', openMem(4)],
  ['entire-mem-keep', ALL, '.en-mem', [...openMem(1), ONE_KEEP, SAID(1, 'Kept.'), FOCUSED('.en-said')]],
  ['entire-mem-elsewhere', ALL, '.en-mem', [...openMem(1), ELSEWHERE, SAID(1, 'Kept.'), FOCUSED('input[type=search]')]],
  ['entire-mem-window-back', ALL, '.en-mem', [...openMem(1), `press:${MEM(1)} [data-k^="retract:"]`, '#confirm-layer.open .en-old', BACK_SHUTS]],
  ['entire-mem-draft', ALL, '.en-mem', [...openMem(1), `press:${MEM(1)} [data-k^="replace:"]`, '#confirm-layer.open textarea', TYPE('Half a new text'),
    `press:${MEM(1)} [data-k^="replace:"]`, '#confirm-layer.open textarea', KEPT_TEXT('Half a new text')]],
  ['entire-mem-phone', ALL, '.en-mem', ['touch:', 'size:390', ...openMem(7), HIGH(`${MEM(7)} .en-acts .btn`),
    `press:${MEM(7)} [data-k^="retract:"]`, '#confirm-layer.open .en-old', act(AGREE), SAID(7, 'Retracted online.'), HIGH(`${MEM(7)} .en-acts .btn`)]],
  ['entire-mem-replace', ALL, '.en-mem', [...openMem(1), `press:${MEM(1)} [data-k^="replace:"]`, '#confirm-layer.open textarea', IN_VIEW]],
  ['entire-mem-retract', ALL, '.en-mem', [...openMem(1), `press:${MEM(1)} [data-k^="retract:"]`, '#confirm-layer.open .en-old', IN_VIEW]],
  ['entire-mem-half', ALL, '.en-mem', [...openMem(7), `press:${MEM(7)} [data-k^="retract:"]`, '#confirm-layer.open .en-old', act(AGREE), SAID(7, 'Retracted online.'),
    `${MEM(7)} [data-k^="retractHere:"]:not(:disabled)`,
    'go:Promise.resolve("entire/memories?q=a&all=1")', ...openMem(7), `press:${MEM(7)} [data-k^="retractHere:"]:not(:disabled)`, '#confirm-layer.open .en-old', IN_VIEW, act(AGREE), SAID(7, 'On this computer it failed'),
    `${MEM(7)} [data-k^="retractHere:"]:not(:disabled)`]],
  ['entire-mem-unsure', 'entire/memories?q=a&demo=unsure', '.en-mem', [`press:${MEM(1)} .en-mem-text`, `${MEM(1)} .note-l a`, `no:.en-acts`]],
  ['entire-mem-noegress', 'entire/memories?q=a&demo=noegress', '.en-mem', [`press:${MEM(1)} .en-mem-text`, `${MEM(1)} .note-l a`, `no:.en-acts`]],
  ['entire-mem-long', 'entire/memories?q=a&demo=long', '.en-mem', [`press:${MEM(90)} .en-mem-text`, `${MEM(90)} .en-acts`,
    `press:${MEM(90)} [data-k^="retract:"]`, '#confirm-layer.open .en-old', IN_VIEW]],
  ['entire-mem-first', 'entire/memories', '.en-one', ['size:320', 'run:' + FIRST_SEARCH('Search the memories of your repositories, on this computer and online. A search sends', 2)]],
  ['entire-mem-first-here', 'entire/memories?demo=noegress', '.en-one', ['size:320', 'run:' + FIRST_SEARCH('Search the memories of your repositories. Asked on this computer only', 0)]],
  ['entire-mem-asking', 'entire/memories?q=a&demo=asking', '.en-mem', ['.en-found']],
  ['entire-mem-held', 'entire/memories?q=a&demo=held', '.en-mems .sk-row', []],
  ['entire-mem-failed', 'entire/memories?q=a&demo=failed', '.en-wrong', ['press:.en-wrong summary', '.en-wrong[open] p']],
  ['entire-mem-nobrain', 'entire/memories?q=a&demo=nobrain', '.en-mem', ['.en-found']],
  ['entire-mem-none', 'entire/memories?q=zzz', '.en-found', []],
  ['entire-agents', 'entire/agents', '.en-agents .tbl', ['.en-ses', 'run:' + KEPT_HERE, 'press:[data-k="in:demo-session-1"]', '.en-spelt']],
  ['entire-agents-unset', 'entire/agents?demo=unset', '.en-agents .tbl', ['run:' + NOT_SET_UP]],
  ['entire-agents-filling', 'entire/agents?demo=filling', '.en-agents .tbl', [SAYS_ABOVE('Still asking about 3 of 4 repositories.', '.en-agents')]],
  ['entire-agents-filling-small', 'entire/agents?demo=filling', '.en-agents .tbl', ['size:320', SAYS_ABOVE('asking', '.en-agents .tbl')]],
  ['entire-agents-none', 'entire/agents?demo=none', '.en-agents .en-h', []],
  ['entire-agents-held', 'entire/agents?demo=held', '.en-agents .sk-row', []],
  ['entire-agents-nosessions', 'entire/agents?demo=nosessions', '.en-agents .tbl', []],
];
const STATES = [
  ...DECIDING,
  ...MEMORY_STATES,
  ['health-same-rows', 'health', '.mach', [SAME_ROWS]],
  ['sessions-names', 'sessions?demo=names', '.tbl tbody tr', [SAME_FACTS]],
  ['press-health', 'health', '.mach .plus', ['changing:health .mach .plus']],
  ['press-people', 'chat?list=people', '.peer-more', ['changing:people .peer-more']],
  ['press-list', 'chat?list=threads', '#kind-btn', ['changing:list #kind-btn']],
  ['press-head', 'chat/t180', '#tv-more', ['changing:thread-head #tv-more']],
  ['press-message', 'chat/t180', '.msg', ['changing:foot .msg-acts [data-k="reply"]']],
  ['joins-card', 'chat/t180', '.msg', [JOINED_TALK, '#conv-col .msg-before', ONE_CARD], '#tv-conv'],
  ['joins-card-small', 'chat/t180', '.msg', ['size:320', JOINED_TALK, '#conv-col .msg-before', 'press:#conv-col .msg-before summary', ONE_CARD], '#tv-conv'],
  ['joins-open', 'chat/t180', '.msg', [JOINED_TALK, '#conv-col .msg-before', 'press:#conv-col .msg-before summary', '#conv-col .msg-before[open]', ONE_CARD], '#tv-conv'],
  ['joins-linked', 'chat/t180', '.msg', [JOINED('(q) => thread(q.threadId, q.joins)'), '#conv-col .msg-before[open]'], '#tv-conv'],
  ['joins-arrives', 'chat/t180', '.msg', [LIVE], '#tv-conv'],
  ['joins-given-back', 'chat/t180', '.msg', [GIVEN_BACK('typed')], '#tv-conv'],
  ['joins-given-back-follows', 'chat/t180', '.msg', [GIVEN_BACK('untouched')], '#tv-conv'],
  ['joins-given-back-chosen', 'chat/t180', '.msg', [GIVEN_BACK('chosen')], '#tv-conv'],
  ['joins-pinned', 'chat/t180?list=threads', '.msg', [PINNED_FOLD], '#tv-conv'],
  ['joins-overview', 'overview', '.att', [JOINED_OVERVIEW], '.ans'],
  ['answers-whole', 'overview', '.ans-b', ['run:' + WHOLE]],
  ['answers-enter-held', 'overview', '.ans-b', ['run:' + SPY, 'hold:.ans-b', '.ans-b.going', `run:(() => {
    if (sessionStorage.getItem('answers')) throw new Error('a key held down sent the answer');
  })()`]],
  ['files-box', 'chat/t180', '.msg', FILES_IN, '.tv .dock'],
  ['files-photo', 'chat/t180', '.msg', FILES_PHOTO, '.tv .dock'],
  ['files-place', 'chat/t180', '.msg', FILES_PLACE],
  ['files-failed', 'chat/t180', '.msg', FILES_FAILED, '.tv .dock'],
  ['files-message', 'chat/t180', '.msg', FILES_MESSAGE, '.tv .msg:last-of-type'],
  ['files-whole', 'chat/t180', '.msg', FILES_WHOLE],
  ['files-details', 'chat/t180', '.msg', [...filesDo(`${FILES_SENT}
    // The details are read again a moment after a message came.
    const { state } = await import('/state.js');
    await f.until('the details with the pictures', () => state.thread.info?.attached?.some((x) => x.name === 'chart-1.png'));`), '#tv-info-btn', '[data-sec="attached"] .ti', `run:[...document.querySelectorAll('[data-sec="attached"]')]
    .find((n) => window.__c.seen(n)).scrollIntoView({ block: 'center', behavior: 'instant' })`, `run:(async () => {
    const f = window.__f;
    const part = () => [...document.querySelectorAll('[data-sec="attached"]')].find((n) => window.__c.seen(n));
    [...part().querySelectorAll('.ti')].find((n) => n.textContent.includes('.png')).click();
    await f.until('the picture from the details', () => document.querySelector('#picture-layer.open img')?.naturalWidth);
    document.querySelector('#picture-layer [aria-label=Close]').click();
    await f.until('it gone', () => !document.querySelector('#picture-layer'));
    if (!part()) document.querySelector('#tv-info-btn').click();
    const link = (await f.until('the details again', part)).querySelector('.lk');
    link.click();
    await f.until('its message', () => document.querySelector('#m-' + link.textContent.slice(1) + '.flash'));
  })()`, '#tv-info-btn']],
  ['files-narrow', 'chat/t180', '.msg', FILES_NARROW],
  ['files-compose', 'chat/t180', '.msg', FILES_COMPOSE],
  ['files-conversation', 'chat/t180', '.msg', FILES_TALK, '#tv-conv .dock'],
  ['files-answer', 'overview', '.att', FILES_ANSWER, '.ans'],
  ['answers-overview', 'overview', '.ans-b', ['run:' + PRESSED]],
  ['answers-counting', 'overview', '.ans-b', ['press:.ans-b', '.ans-b.going'], '.ans-b.going'],
  ['answers-page-left', 'overview', '.ans-b', ['run:' + LEFT, 'go:Promise.resolve("usage")', `run:(() => {
    if (!sessionStorage.getItem('answers')) throw new Error('the answer was lost with the page');
  })()`]],
  ['answers-chat', 'chat', '#threadlist [role=option]', ['press:#wait-pill', '#tv-conv .ans-b', 'press:#tv-conv .ans-b', '#tv-conv .ans-b.going'], '#tv-conv'],
  ['waiting-walk', 'chat', '#threadlist [role=option]', ['run:' + WALK], '#tv-conv'],
  ['pins', 'chat/t180?list=threads', '.msg', ['run:' + PINS]],
  ['pins-row', 'chat?list=threads', '#threadlist [role=option]', ['run:document.querySelector("#threadlist [role=option]:nth-child(2)").focus()', '#row-act:not([hidden]) #row-pin'], '#threadlist-wrap'],
  ['group-badge-row', 'chat?list=threads', '#threadlist .badge.grp', [`run:(() => {
    const badge = [...document.querySelectorAll('#threadlist .badge.grp')].find((n) => n.textContent === '@team-api');
    badge.dispatchEvent(new PointerEvent('pointerenter'));
    if (!badge.dataset.tip.includes('The shop API')) throw new Error('the badge of a row does not say the description: ' + badge.dataset.tip);
  })()`], '#threadlist-wrap'],
  ['group-about', 'group/team-api/settings', '#group-for', ['run:' + ABOUT], '.group-about'],
  ['group-about-listed', 'groups', '.tbl', [`run:(() => {
    if (!document.querySelector('.tbl').textContent.includes('The shop API')) throw new Error('the list does not say what a group is for');
  })()`]],
  // The widest line of the name column, on the narrowest table: cut with its sign.
  ['groups-mine-cut', 'groups', '.tbl', ['size:768', `init:${MINE}`, 'go:Promise.resolve("groups")', 'a[href$="group/quarterly-capacity-plans"]', `run:(() => {
    const line = [...document.querySelectorAll('.tbl small')].find((n) => n.textContent.includes('you start threads'));
    if (getComputedStyle(line).textOverflow !== 'ellipsis' || line.scrollWidth <= line.clientWidth) throw new Error('the line is not cut');
    if (line.getBoundingClientRect().right > line.closest('td').getBoundingClientRect().right) throw new Error('the line runs past its cell');
  })()`]],
  ['right-now-names', 'overview', '.talk-c p', [`run:(() => {
    const bold = [...document.querySelectorAll('.talk-c p b')];
    if (!bold.length || bold.some((b) => !b.querySelector('a.who-link[href*="/session/"]'))) throw new Error('a name in the caption leads nowhere');
  })()`]],
  ['group-settings-small', 'group/team-api/settings', '#group-for', ['size:320', `run:(() => {
    const main = document.querySelector('.main');
    if (main.scrollWidth > main.clientWidth) throw new Error('it can be pushed sideways at 320');
  })()`], '.group-about'],
  ['group-settings-wide', 'group/team-api/settings', '#group-for', ['size:1280', DELETE_LINE, 'size:2560', DELETE_LINE]],
  ['waiting-thread', 'chat?list=threads&show=all', '#threadlist [role=option]', ['run:' + WALK_THREAD], '#tv-conv'],
  ['waiting-card', 'chat', '#threadlist [role=option]', ['press:#wait-pill', '#tv-conv .ans-b', 'run:' + WAITING_CARD], '#tv-conv'],
  ['waiting-card-phone', 'chat', '#threadlist [role=option]', ['size:390', 'press:#wait-pill', '#tv-conv .ans-b', 'run:' + WAITING_CARD], '#tv-conv'],
  ['waiting-card-360', 'chat', '#threadlist [role=option]', ['size:360', 'press:#wait-pill', '#tv-conv .ans-b', 'run:' + WAITING_CARD], '#tv-conv'],
  ['waiting-card-small', 'chat', '#threadlist [role=option]', ['size:320', 'press:#wait-pill', '#tv-conv .ans-b', 'run:' + WAITING_CARD], '#tv-conv'],
  ['row-tapped', 'chat?list=threads', '#threadlist [role=option]', ['touch:', 'size:390', 'go:Promise.resolve("chat?list=threads")', '#threadlist [role=option]',
    'tap:#threadlist [role=option]:nth-child(2)', '.msg', 'run:' + NO_BAR, 'key:ArrowDown', '#row-act:not([hidden])'], '#threadlist-wrap'],
  ['waiting-from-overview', 'overview', '.att', ['leave:#wait-pill', '#tv-conv .quote:not([hidden])', '#tv-conv .msg.waiting'], '#tv-conv'],
  ['width-dragged', 'chat/t180', '.msg', [usualIs('#fold-list', 'list'), 'drag:.edge-list 64',
    panels(`await is('the dragged list', () => wide('#fold-list'), Math.min(Number(sessionStorage.getItem('list')) + 64, innerWidth * 0.36));
      sessionStorage.setItem('list', wide('#fold-list'));`), 'go:Promise.resolve("chat/t180")', usualIs('#fold-list', 'list')]],
  ['width-clicked', 'chat/t180', '.msg', [usualIs('#fold-list', 'list'), 'drag:.edge-list 0',
    panels(`await is('the clicked list', () => wide('#fold-list'), Math.min(40 * rem, innerWidth * 0.36));`), 'drag:.edge-list 0',
    usualIs('#fold-list', 'list')]],
  ['width-keyed', 'chat/t180', '.msg', [KEYED]],
  ['width-of-a-big-screen', 'chat/t180', '.msg', ['size:2560', 'go:Promise.resolve("chat/t180")', panels(`key('.edge-list', 'End');
    if ($('#tv-info').checkVisibility()) key('.edge-info', 'End');`), 'size:1280', 'go:Promise.resolve("chat/t180")',
    panels(`await is('the list kept wide', () => wide('#fold-list'), Math.min(40 * rem, innerWidth * 0.36));
      if (localStorage.getItem('murmur-w-list') !== '40') throw new Error('the width was lost: ' + localStorage.getItem('murmur-w-list'));
      if ($('.tv-host').scrollWidth > $('.tv-host').clientWidth) throw new Error('the thread can be pushed sideways');
      if (wide('.tv-host > .tv') < 24 * rem - 1) throw new Error('the messages have only ' + wide('.tv-host > .tv') + ' px');`)]],
  ['width-conversation', 'chat?list=threads&show=all', '#threadlist [role=option]', [
    `go:fetch('/api/map?tree=1').then((r) => r.json()).then((r) => 'chat/t' + r.threads.sort((a, b) => b.messages - b.conversations - a.messages + a.conversations)[0].threadId)`,
    '.replies', 'press:.replies', '#conv-col .msg', panels(`const before = wide('#tv-conv');
      key('.edge-conv', 'ArrowLeft');
      await is('the wider conversation', () => wide('#tv-conv'), before + rem);`)], '#tv-conv'],
  ['width-touch', 'chat/t180', '.msg', ['touch:', 'size:1024', 'go:Promise.resolve("chat/t180")', '.msg', HANDLES,
    'press:#tv-info-btn', HANDLES, 'press:.replies', '#conv-col .msg', HANDLES, 'size:1440', HANDLES]],
  ['width-touch-map', 'map?view=map', '.mp-svg .mp-name', ['touch:', 'size:1024', 'go:Promise.resolve("map?view=map")', '.mp-svg .mp-name', HANDLES]],
  ['names-under-a-finger', 'chat/t180', '.msg', ['touch:', 'go:Promise.resolve("chat/t180")', '.msg', NAMES]],
  ['map-new-tab', 'map?view=map', '.mp-svg .mp-name', ['newtab:.mp-svg a.mp-point']],
  ['width-map', 'map?view=map', '.mp-svg .mp-name', [panels(`const before = wide('.mp-side');
    key('.edge-map', 'ArrowLeft', true);
    await is('the wider list beside the map', () => wide('.mp-side'), before + 4 * rem);`)]],
  ['handoff-session', 'session/api-builder', '.att, .panel', HANDOFF],
  // The summary comes into sight: its heading is at the top of the page and inside the window.
  ['handoff-summary', 'session/api-builder', '.att, .panel', [...HANDOFF, 'press:.ho-summary ~ .win-foot button:last-child',
    'run:new Promise((done) => setTimeout(done, 300))', `run:(() => {
      const head = document.querySelector('.ho-page span');
      if (head?.textContent !== '## Summary') throw new Error('no summary');
      const at = head.getBoundingClientRect();
      const below = at.top - document.querySelector('.ho-page').getBoundingClientRect().top;
      if (below > 30) throw new Error('the heading of the summary is ' + below + ' px below the top of the page');
      for (const box of ['.ho-page', '.win-body:has(> .ho-page)'].map((s) => document.querySelector(s).getBoundingClientRect())) {
        if (at.top < box.top - 1 || at.bottom > box.bottom + 1) throw new Error('the heading of the summary is out of sight: ' + at.top + ' in ' + box.top + ' to ' + box.bottom);
      }
    })()`]],
  // Its place slides open: what is measured meanwhile, the height of its box and the end of its texts, has to be right after.
  ['conversation', 'chat?list=threads&show=all', '#threadlist [role=option]', [
    `go:fetch('/api/map?tree=1').then((r) => r.json()).then((r) => 'chat/t' + r.threads.sort((a, b) => b.messages - b.conversations - a.messages + a.conversations)[0].threadId)`,
    '.replies', 'press:.replies', '#conv-col .msg', 'run:new Promise((done) => setTimeout(done, 600))', `run:(() => {
      const list = document.querySelector('.conv-scroll');
      const left = list.scrollHeight - list.scrollTop - list.clientHeight;
      if (left > 1) throw new Error('it opens ' + left + ' px above its newest message');
      const box = document.querySelector('#tv-conv textarea').offsetHeight;
      if (box > 60) throw new Error('its empty box is ' + box + ' px high');
      for (const s of [list, document.querySelector('.tv-scroll')]) {
        if (s.scrollWidth > s.clientWidth) throw new Error(s.className + ' can be pushed ' + (s.scrollWidth - s.clientWidth) + ' px sideways');
      }
    })()`], '#tv-conv'],
  ['conversation-answers', 'chat?list=threads&show=all', '#threadlist [role=option]', [
    `go:fetch('/api/threads?limit=200').then((r) => r.json()).then((r) => 'chat/t' + r.find((t) => t.name === 'Release checklist').threadId)`,
    '.replies', 'run:' + ANSWERS], '#tv-conv'],
  ['thread-gone-on', 'chat?list=threads&show=all', '#threadlist [role=option]',
    [`go:fetch('/api/threads?limit=200').then((r) => r.json()).then((r) => 'chat/t' + r.find((t) => t.part === 1).threadId)`, '.tv-link']],
  ['long-title-thread', 'chat?list=threads&show=all', '#threadlist [role=option]', [`init:${longTitle}`, ofTitle, '.tv-head']],
  ['long-title-list', 'chat?list=threads&show=all', '#threadlist [role=option]',
    [`init:${longTitle}`, 'go:Promise.resolve("chat?list=threads&show=all")', '#threadlist [role=option]']],
  ['long-title-assistant', 'settings', '[data-k="try"]', [`init:${longTitle}`, 'go:Promise.resolve("settings")', '[data-k^="undo:"]'],
    '[data-k="undo:3"]'],
  ['thread-named', 'chat', '#threadlist [role=option]',
    ["go:fetch('/api/assistant').then((r) => r.json()).then((r) => 'chat/t' + r.changes.find((c) => c.title.startsWith('Daily report')).threadId)", '.tv-head']],
  ['thread-commits', 'chat', '#threadlist [role=option]', [ofCommit('4f2a9c1'), '#tv-info-btn', 'press:[data-k^="commits:"]', '.cm-row'], '.cm-list'],
  ['thread-commits-all', 'chat', '#threadlist [role=option]',
    [ofCommit('4f2a9c1'), '#tv-info-btn', 'press:[data-k^="commits:"]', '[data-k="all"]', 'press:[data-k="all"]', '.cm-list li:nth-child(2)'], '.cm-list'],
  ['session-commits', 'session/api-builder', '.cm-row', ['.cm-list'], '.cm-list'],
  ['commit-asked', 'search?q=4f2a9c1', '.cm-row', ['press:.cm-row', '.cm-points', 'no:.sr-none'], '.cm-points'],
  ['commit-threads-all', 'search?q=4f2a9c1', '.cm-row',
    ['press:.cm-row', '[data-k="all"]', 'press:[data-k="all"]', '.cm-detail li:nth-child(2) a.cm-text'], '.cm-detail li:nth-child(2) a.cm-text'],
  ['commit-not-asked', 'search?q=b83e05a', '.cm-row', ['press:.cm-row', '[data-k="ask"]'], '[data-k="ask"]'],
  ['assistant-models', 'settings', '[data-k="provider:codex"]', ['press:[data-k="provider:codex"]', '[data-k^="model:"]'], '[data-k="provider:codex"]'],
  ['assistant-key', 'settings', '[data-k="try"]', [`run:fetch('/api/assistant', { method: 'POST',
    body: JSON.stringify({ provider: 'local', address: 'http://pc.lan:8080', key: 'typed', model: 'qwen3-30b' }) })
    .then(() => import('/state.js')).then(({ redraw }) => redraw('page'))`, '[data-k="key"]'], '[data-k="key"]'],
  ['assistant-trial', 'settings', '[data-k="try"]', ['press:[data-k="try"]', '.set-note[role=status]'], '.set-note[role=status]'],
  ['assistant-paused', 'settings', '[data-k="try"]', [`run:(() => { const real = window.fetch; window.fetch = async (...a) => {
    const res = await real(...a);
    if (!String(a[0]).endsWith('api/assistant') || a[1]?.method === 'POST') return res;
    const at = Date.now();
    return new Response(JSON.stringify({ ...await res.json(), error: { at, model: 'haiku', message: 'rate limit reached' }, pausedUntil: at + 600000 }),
      { headers: { 'content-type': 'application/json' } });
  }; return import('/state.js').then(({ redraw }) => redraw('page')); })()`, '.set-note[role=status]'], '.set-note[role=status]'],
  ['commits-and-search', 'settings', '[data-k="online"]', ['[data-k="online"]'], '[data-k="online"]'],
  ['search-hash', 'search?q=4f2a9c1', '.cm-row', ['[data-k="deeper"]'], '.cm-list'],
  ['search-deeper', 'search?q=limit', '[data-k="deeper"]', ['press:[data-k="deeper"]', '.cm-text'], '[data-k="deeper"]'],
  ['usage-assistant', 'usage', '.tbl tbody tr', ['.u-table[aria-label*="assistant"]'], '.u-table[aria-label*="assistant"]'],
  ['map-direct', 'map/:direct', '.tr-thread', []],
  ['map-shut', 'map/@no-such-team', '.tr-hint', ['run:' + SHUT]],
  ['map-strands', 'map/@team-api', '.tr-thread', ['run:' + STRANDS]],
  ['map-thread', 'map/@team-api', '.tr-thread', ['press:.tr > li > ul > li:first-child > .tr-node > .tr-tw', '.tr-conv']],
  ['entire-form', 'settings', '[data-k="entire-setup"]', ENTIRE],
  ['entire-plan', 'settings', '[data-k="entire-setup"]', [...ENTIRE, 'press:.en > .win-foot .btn-primary', '.en-lines', entireFits]],
  // The demo picks its state from `?demo=`.
  ['entire-asks', 'entire/review/ada/shop-api/86', '.en-row', ['.en-ask a']],
  ['entire-merged', 'entire/review/ada/harbor/33', '.en-row', ['run:' + MERGED]],
  // Nothing is known of a shut group, and shut again it is still known what it holds.
  ['entire-except', 'entire?demo=except', '.en-row', [...OPEN_GROUP('quiet'), ...OPEN_GROUP('updates'), 'press:[data-k="g:updates"]',
    '[data-k="g:updates"][aria-expanded="false"]', '.en-except', 'run:' + EXCEPT, 'press:.en-except button', '[data-k="g:updates"][aria-expanded="true"]']],
  ['entire-shut', 'entire', '.en-row', [NOT_LOOKED(5)]],
  ['entire-shut-small', 'entire?demo=quiet', '.en-row', ['size:320', SAYS_ABOVE('Nothing in progress needs you'), NOT_LOOKED(5)]],
  ['entire-looking', 'entire?demo=looking', '.en-row', [...OPEN_GROUP('quiet'), SAYS_ABOVE('Still looking at 3 of 7.'), SAYS_ABOVE('still looking', '[data-k="g:quiet"]')]],
  ['entire-looking-small', 'entire?demo=looking', '.en-row', ['size:320', ...OPEN_GROUP('quiet'), SAYS_ABOVE('still looking', '[data-k="g:quiet"]')]],
  ['entire-opened', 'entire', '.en-row', [...OPEN_GROUP('quiet'), NOT_LOOKED(2)]],
  ['entire-opened-small', 'entire', '.en-row', ['size:320', ...OPEN_GROUP('quiet'), NOT_LOOKED(2)]],
  ['entire-none-picked', 'entire', '.en-row', ['run:' + NONE_PICKED]],
  ['entire-search', 'entire', '.en-row', ['run:' + SEARCH, '[data-k="g:quiet"][aria-expanded="true"]']],
  ['entire-review', 'entire/review/ada/harbor/83', '.en-review .en-stop', []],
  ['entire-back', 'entire', '.en-row', ['press:.en-main', '.en-review .en-stop', 'run:history.back()', 'run:' + BACK]],
  ['entire-nothing', 'entire/review/ada/web-app/84', '.en-review .en-stop', []],
  ['entire-quiet', 'entire?demo=quiet', '.en-row', [...OPEN_GROUP('quiet'), ...OPEN_GROUP('updates'), SAYS_ABOVE('Nothing needs you')]],
  ['entire-unlooked', 'entire?demo=unlooked', '.en-row', [SAYS_ABOVE('2 could not be looked at.'), ...OPEN_GROUP('updates'), SAYS_ABOVE('3 could not be looked at.')]],
  ['entire-signed-out', 'entire?demo=signed-out', '.en-row', ['.en-trouble']],
  ['entire-missing', 'entire?demo=missing', '.en-trouble', []],
  ['entire-held', 'entire?demo=held', '.en-list .sk-row', ['run:' + HELD]],
  ['entire-many', 'entire?demo=many', '.en-row', ['press:[data-k="g:quiet"]', 'press:[data-k="g:updates"]', 'run:' + MANY]],
  ['entire-failed', 'entire?demo=failed', '.en-row', ['.en-trouble']],
];
// What opens a window or a menu. Every one on a page is opened.
const OPENERS = '[aria-haspopup]:not([disabled]), #new-btn, #cmdk-btn, #foot-keys, #tv-info-btn, .ph-btns .btn-primary, .btn-danger-t';
// What must have a tooltip.
const MUST = 'a[href], button, [role=button], [role=tab], [role=radio], [role^=menuitem], input[type=checkbox], .badge, .rb, .count, .dchip, .dot,'
  + ' .mdot, .num, time, .bar, .meter, .mp-point, .mp-line, .arc .hit, .arc-n';
// A part of a control may leave the words to the control it is in.
const PARTS = '.num, .dot, .mdot';
// selector and reason. At most 15, each one signed by the lead.
const NO_TIP = [
  ['.pal-item', 'a search result or command: its row shows what it is, where it leads and its key'],
  ['.menu .mi, .menu .mi .mdot', 'a menu choice: its words and second line say what it does'],
  ['#threadlist-wrap [role=option]', 'a row of the list: it shows subject or words, people and time, and a press opens it'],
  ['.tr-a', 'a row of the tree, as a thread row: title, purpose, count, time and who is waited for, and a press opens it'],
  ['.who-name', 'a name leads to its page; cut, or under a display name, it shows the whole name and the handle'],
  ['#confirm-cancel, #confirm-ok, .win-foot [data-close]', 'the two answers of a question and Cancel: the words say it all'],
];

const LONG_TEAM = 'platform-reliability-and-billing';
// The windows every page opens the same.
const FRAME = ['new-btn', 'cmdk-btn', 'foot-keys'];
const framed = new Set();
const failed = [];
for (const file of readdirSync(join(root, 'dashboard/pages'))) {
  const name = /^(.*)\.html$/.exec(file)?.[1];
  if (name && !PAGES.some(([, page]) => page === name)) failed.push(`dashboard/pages/${file} has no address in this script`);
}
if (NO_TIP.length > 15) failed.push('NO_TIP has more than 15 entries');
const AXE = readFileSync(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8');
const spent = {};
const covered = NO_TIP.map(() => new Set());
const findings = new Map();

// Runs in the page.
const HELPERS = `window.__c = {
  seen(n) {
    const r = n.getBoundingClientRect();
    return (r.width > 1 || r.height > 1) && r.bottom + scrollY > 0 && !n.closest('[hidden], [inert]') && n.checkVisibility({ visibilityProperty: true });
  },
  name: (n) => n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + [...n.classList].map((c) => '.' + c).join('')
    + ' "' + (n.getAttribute('aria-label') || n.textContent).trim().replace(/\\s+/g, ' ').slice(0, 30) + '"',
  tipped: (n) => !!n.dataset.tip || (n.classList.contains('icon-btn') && n.hasAttribute('aria-label')),
  audit(scope) {
    const root = document.querySelector(scope) || document.body;
    const none = ${JSON.stringify(NO_TIP.map(([s]) => s))};
    const bare = [], excused = none.map(() => []);
    for (const n of root.querySelectorAll(${JSON.stringify(MUST)})) {
      if (!this.seen(n) || this.tipped(n)) continue;
      if (n.matches(${JSON.stringify(PARTS)}) && n.parentElement.closest('[data-tip], .icon-btn[aria-label]')) continue;
      const i = none.findIndex((s) => n.matches(s));
      if (i < 0) bare.push(this.name(n)); else excused[i].push(this.name(n));
    }
    // The text beside it says it already. A cut one shows itself whole.
    const plain = (text) => text.trim().replace(/\\s+/g, ' ');
    const cut = (n) => [n, ...n.querySelectorAll('*')].some((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).textOverflow === 'ellipsis');
    const again = [...root.querySelectorAll('[data-tip]')].filter((n) => this.seen(n) && !cut(n)
      && [n, n.querySelector('.mp-name')].some((x) => x && plain(x.textContent) === plain(n.dataset.tip))).map((n) => this.name(n));
    return { bare, excused, again,
      titles: [...document.querySelectorAll('[title], svg title')].map((n) => this.name(n.closest('[title]') || n.parentNode)) };
  },
  // A link stretched over its tile or its row takes the pointer from what lies in it: that tooltip can never show.
  under(scope) {
    const found = [];
    for (const n of (document.querySelector(scope) || document.body).querySelectorAll('[data-tip]')) {
      if (!this.seen(n) || n.disabled) continue;
      const inside = (r) => r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
      const show = () => n.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const look = () => {
        const r = n.getClientRects()[0];
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y)?.closest('a, button');
        return { x, y, hit: hit && !hit.contains(n) && !n.contains(hit) ? hit : null };
      };
      if (!inside(n.getClientRects()[0])) show();
      // Under a foot that stands still while its window scrolls: scrolled up, it is free.
      if (look().hit) show();
      const { x, y, hit } = look();
      if (!hit) continue;
      // Its own box is elsewhere: only what it stretches over the rest is here. A hit at its very edge is within a px of it.
      const own = hit.getBoundingClientRect();
      if (x < own.left - 1 || x > own.right + 1 || y < own.top - 1 || y > own.bottom + 1) found.push(this.name(n) + ' under ' + this.name(hit));
    }
    return found;
  },
  // Letters that do not stand in the middle of their round picture.
  off(scope) {
    const root = document.querySelector(scope) || document.body;
    return [...root.querySelectorAll('.av')].filter((n) => this.seen(n)).flatMap((n) => {
      const words = document.createRange();
      const letters = [...n.childNodes].filter((c) => !c.matches?.('.pd, svg') && c.textContent.trim());
      if (!letters.length) return [];
      words.setStartBefore(letters[0]);
      words.setEndAfter(letters.at(-1));
      const [a, b] = [words.getBoundingClientRect(), n.getBoundingClientRect()];
      const [x, y] = [a.left + a.right - b.left - b.right, a.top + a.bottom - b.top - b.bottom].map((d) => d / 2);
      return Math.max(Math.abs(x), Math.abs(y)) > 1 ? [n.textContent + ' ' + x.toFixed(1) + ' and ' + y.toFixed(1) + ' px, in ' + this.name(n.parentElement)] : [];
    });
  },
  // What lies over the left or right edge of the screen and is not in something that scrolls sideways.
  outside(scope) {
    const sideways = (n) => {
      for (let p = n.parentElement; p; p = p.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 1 && !p.matches(${JSON.stringify(DOWN)})) return true;
      }
      return false;
    };
    // Words cut with a mark end where their box does.
    const shownOf = (n, { left, right }) => {
      for (let p = n; p; p = p.parentElement) {
        if (getComputedStyle(p).textOverflow !== 'ellipsis') continue;
        const box = p.getBoundingClientRect();
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      return { left, right };
    };
    const over = ({ left, right }) => right - left > 1 && (left < -0.5 || right > innerWidth + 0.5);
    const root = document.querySelector(scope) || document.body;
    return [root, ...root.querySelectorAll('*')].filter((n) => {
      if (!this.seen(n) || n.getBoundingClientRect().width <= 1) return false;
      const boxes = n.matches(${JSON.stringify(READ)}) ? [n.getBoundingClientRect()] : [];
      for (const text of n.childNodes) {
        if (text.nodeType !== 3 || !text.textContent.trim()) continue;
        const words = document.createRange();
        words.selectNodeContents(text);
        boxes.push(...[...words.getClientRects()].map((r) => shownOf(n, r)));
      }
      return boxes.some(over) && !sideways(n);
    }).map((n) => this.name(n));
  },
  tip() {
    const t = document.getElementById('tip');
    return t && !t.hidden && t.textContent ? t : null;
  },
  // What one sees of a control: the bar of a day with the number on it, the words of a name.
  sees(n) {
    const { left, right, top, bottom } = n.getBoundingClientRect();
    if (n.matches('.bar')) return { left, right, bottom, top: n.firstElementChild ? n.firstElementChild.getBoundingClientRect().top - (n.dataset.top ? 16 : 0) : bottom };
    if (!n.matches('.who-name')) return { left, right, top, bottom };
    const words = document.createRange();
    words.selectNodeContents(n);
    const r = words.getBoundingClientRect();
    return { left: Math.max(left, r.left), right: Math.min(right, r.right), top, bottom };
  },
  // Where the tooltip stands, against the control it describes.
  place() {
    const t = this.tip();
    const n = document.querySelector('[aria-describedby~="tip"]');
    if (!t || !n) return null;
    t.getAnimations().forEach((a) => a.finish());
    const a = t.getBoundingClientRect();
    const entry = n.closest('.rail a, .peer');
    const beside = !!entry && a.left >= entry.getBoundingClientRect().right;
    const b = this.sees(beside ? entry : n);
    if (a.left < 0 || a.top < 0 || a.right > innerWidth || a.bottom > innerHeight) return 'tooltip outside the window';
    if (a.left < b.right && b.left < a.right && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) return 'tooltip covers ' + this.name(n);
    const gap = beside ? a.left - b.right : a.top >= b.bottom - 0.5 ? a.top - b.bottom : b.top - a.bottom;
    const middle = (a.left + a.right) / 2 - (b.left + b.right) / 2;
    if (!beside && Math.abs(middle) > 1 && a.left > 9 && a.right < innerWidth - 9) return 'tooltip ' + Math.round(middle) + ' px beside the middle of ' + this.name(n);
    if (gap < 4 || gap > 8) return 'tooltip ' + Math.round(gap) + ' px from ' + this.name(n);
    // The one of a day lets the pointer through to the other days; what lies over it is looked for all the same.
    t.style.pointerEvents = 'auto';
    const over = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
    t.style.pointerEvents = '';
    if (!t.contains(over)) return 'something lies over the tooltip of ' + this.name(n);
    return '';
  },
  // Brings the first tipped element that is not whole in the window to its middle; false at the end of the page.
  further() {
    const n = [...document.querySelectorAll('main [data-tip]')].find((x) => this.seen(x) && x.getClientRects()[0].bottom > innerHeight);
    const top = n?.getBoundingClientRect().top;
    n?.scrollIntoView({ block: 'center', behavior: 'instant' });
    return !!n && n.getBoundingClientRect().top !== top;
  },
  // Points where a tipped element can be pointed at: so many of them, evenly, and every day of a chart.
  points(scope, most) {
    const out = [];
    for (const n of (document.querySelector(scope) || document.body).querySelectorAll('*')) {
      if (!n.dataset || !this.tipped(n) || !this.seen(n) || n.disabled) continue;
      if (n.classList.contains('av') && n.parentElement.textContent.includes(n.dataset.tip)) continue;
      const r = n.getClientRects()[0];
      // Whole pixels, as the pointer goes to them: a line is one wide.
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      // The foot of a day is where the tooltip of an empty one stands.
      if (n.matches('.bar') && r.bottom > innerHeight) continue;
      const at = document.elementFromPoint(x, y);
      if (at && n.contains(at)) out.push({ x, y, day: n.matches('.bar'), name: this.name(n) });
    }
    const step = Math.max(1, out.length / most);
    const some = Array.from({ length: Math.min(most, out.length) }, (_, i) => out[Math.floor(i * step)]);
    return [...new Set([...some, ...out.filter((p) => p.day)])];
  },
};`;

// A text as a literal in code for the page: JSON alone leaves <, > and two line separators as they are.
const quoted = (text) => JSON.stringify(text).replace(/[<>\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const runIn = (page) => async (expression) => {
  const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
};
/* In a browser of its own, behind another tab: a question gives a notification, the answer closes it, and a page change leaves it. */
async function notices({ newPage, send }) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { page, goto } = await newPage({ browserContextId, newWindow: true });
  const run = runIn(page);
  await goto('chat');
  await send('Browser.grantPermissions', { browserContextId, origin: await run('location.origin'), permissions: ['notifications'] });
  await run(`localStorage.setItem('murmur-notify', '1')`);
  await (await newPage({ browserContextId })).page('Page.bringToFront');
  // Chrome forgets a notification that is being shown while somebody asks for them, so the page first has to say that it told of the message.
  const told = async (id) => {
    for (let left = 60; left > 0 && !await run(`Number((localStorage.getItem('murmur-told') || '').split(' ')[1]) >= ${id}`); left--) {
      await new Promise((done) => setTimeout(done, 200));
    }
  };
  const shown = async (want, id) => {
    await told(id);
    let got;
    for (let left = 60; left > 0; left--) {
      got = await run(`navigator.serviceWorker.getRegistration('/notices/').then((r) => r ? r.getNotifications() : [])
        .then((all) => all.map((n) => [n.title, n.body, n.tag].join(' | ')).join())`);
      if (got === want) return;
      await new Promise((done) => setTimeout(done, 200));
    }
    failed.push(`notices: "${got}", not "${want}"`);
  };
  const ask = (text) => run(`import('/state.js').then(({ state }) => window.murmurDemo.post(180, 'api-lead', ${JSON.stringify(text)}, { [state.owner]: 'delivered' }, { kind: 'question' }).id)`);
  // What waits when a browser looks for the first time is no news to it.
  await told(0);
  const id = await ask('Which region first?\nThe second line.');
  await shown('api-lead in @team-api | Which region first? | murmur-thread-180', id);
  const reply = await run(`fetch('/api/reply', { method: 'POST', body: JSON.stringify({ messageId: ${id}, body: 'The north one.' }) })
    .then((r) => r.json()).then((r) => r.messageId)`);
  await shown('', reply);
  const next = await ask('And then?');
  await shown('api-lead in @team-api | And then? | murmur-thread-180', next);
  // What a question took in is done: the notice is the question's, once.
  const joined = await run(`(async () => { const { state } = await import('/state.js');
    const m = window.murmurDemo.post(180, 'api-lead', 'Which of the two?', { [state.owner]: 'delivered' }, { kind: 'question', joins: ${next} });
    await fetch('/api/ack', { method: 'POST', body: JSON.stringify({ ids: [${next}] }) });
    return m.id; })()`);
  await shown('api-lead in @team-api | Which of the two? | murmur-thread-180', joined);
  await goto('groups');
  await new Promise((done) => setTimeout(done, 1000));
  await shown('api-lead in @team-api | Which of the two? | murmur-thread-180', joined);
}
async function check({ newPage, listeners, send }, size, [link, file, ready], state) {
  const where = `${state?.[0] ?? link} at ${String(size.width)}${size.text ? ` with ${String(size.text)} px text` : ''}`;
  const wrong = [];
  const errors = [];
  // What a browser keeps is shared by its pages: a state that keeps widths has a browser of its own.
  const own = state?.[0].startsWith('width-') ? await send('Target.createBrowserContext') : {};
  const { sessionId, page, goto, close } = await newPage({ ...own, newWindow: true });
  const listen = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    // The page for a wrong address is itself answered with 404.
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !(file === 'missing' && m.params.entry.url?.endsWith(`/${link}`))) {
      errors.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    }
  };
  listeners.add(listen);
  const run = runIn(page);
  // Looks are counted, not time: a page that stood still first gets to do what was due.
  const until = (test, ms) => run(`(async () => {
    for (let left = ${ms / 25}; ; left--) {
      const got = (${test})();
      if (got || left <= 0) return got || null;
      await new Promise((done) => setTimeout(done, 25));
    }
  })()`);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const frames = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))';
  const mouse = (x, y, type = 'mouseMoved', more = {}) => page('Input.dispatchMouseEvent', { type, x, y, ...more });
  const key = async (name, code, modifiers = 0, text) => {
    for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) {
      await page('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers, text: type === 'keyDown' ? text : undefined });
    }
  };
  const fail = (what) => wrong.push(what);
  const timed = async (part, fn) => {
    const at = Date.now();
    try { return await fn(); } finally { spent[part] = (spent[part] ?? 0) + Date.now() - at; }
  };
  const edges = (scope, what) => timed('edges', async () => {
    for (const n of new Set(await run(`window.__c.outside(${JSON.stringify(scope)})`))) fail(`${what}over the edge of the screen: ${n}`);
    for (const n of new Set(await run(`window.__c.off(${JSON.stringify(scope)})`))) fail(`${what}letters out of the middle: ${n}`);
    for (const n of await run(`[...document.querySelectorAll('.tabs')].filter((n) => n.scrollHeight > n.clientHeight).map((n) => window.__c.name(n))`)) fail(`${what}a finger drags it up and down: ${n}`);
  });
  const audit = (scope, what) => timed('words', async () => {
    await edges(scope, what);
    const { bare, again, titles, excused } = await run(`window.__c.audit(${JSON.stringify(scope)})`);
    for (const [i, names] of excused.entries()) for (const n of names) covered[i].add(`${link} ${n}`);
    for (const n of new Set(bare)) fail(`${what}no tooltip: ${n}`);
    for (const n of new Set(again)) fail(`${what}its tooltip only says its text again: ${n}`);
    for (const n of new Set(titles)) fail(`${what}a title is left: ${n}`);
  });
  const covering = (scope, what) => timed('words', async () => {
    for (const n of new Set(await run(`window.__c.under(${JSON.stringify(scope)})`))) fail(`${what}its tooltip cannot be reached: ${n}`);
  });
  // Half faded in, everything has too little contrast.
  const settled = () => run(`${frames}.then(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))).then(() => 0)`);
  const axe = (scope, what) => timed('axe-core', async () => {
    if (!await run('!!window.axe')) await run(`${AXE};0`);
    await settled();
    const found = await run(`window.axe.run(document.querySelectorAll(${JSON.stringify(scope)}), { resultTypes: ['violations'], rules: { 'target-size': { enabled: true } } })
      .then((r) => r.violations.flatMap((v) => v.nodes.map((n) => v.id + ' ' + n.target.join(' '))))`);
    for (const f of found) {
      if (!findings.has(f)) findings.set(f, `${where} ${what}`);
      fail(`${what}axe-core: ${f}`);
    }
  });
  const away = async () => {
    await mouse(1, 1);
    await run('document.activeElement?.blur()');
    await until('() => !window.__c.tip()', 800);
  };
  const shown = async () => {
    const got = await until('() => window.__c.place() !== null', 1000);
    // A row slides aside under the pointer: its tooltip stands once the row does.
    return got === null ? 'no tooltip' : await until('() => window.__c.place() === ""', 2000) === null ? run('window.__c.place()') : '';
  };
  // Pointer from one to the next, as a reader does: the first waits, the rest follow at once.
  const hover = (scope, what, most) => timed('pointer', async () => {
    await away();
    const seen = new Set();
    for (const { x, y, name } of await run(`window.__c.points(${JSON.stringify(scope)}, ${most})`)) {
      await mouse(1, 1);
      await run('document.querySelector("[aria-describedby~=tip]")?.removeAttribute("aria-describedby")');
      await mouse(x, y);
      let bad = await shown();
      if (bad === 'no tooltip') {
        bad += ` on ${name}, under the pointer is ${await run(`(() => { const n = document.elementFromPoint(${x}, ${y}); return n ? window.__c.name(n) : 'nothing'; })()`)}`;
      }
      if (bad && !seen.has(bad)) { seen.add(bad); fail(`${what}pointer: ${bad}`); }
    }
  });
  // Up and down a column of entries: with the tooltip of one open, the pointer reaches the next one and not the tooltip.
  const column = (selector) => timed('columns', async () => {
    await away();
    const spots = `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((n) => window.__c.seen(n)).slice(0, 10)
      .map((n) => { const r = n.getBoundingClientRect(); return { n, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })`;
    const all = await run(`${spots}.map(({ x, y }) => ({ x, y }))`);
    if (all.length < 3) fail(`column ${selector}: ${all.length} entries`);
    for (const [i, { x, y }] of all.entries()) {
      await mouse(x, y);
      if (!await until(`() => window.__c.tip() && ${spots}[${i}].n.contains(document.querySelector('[aria-describedby~="tip"]'))`, 1000)) fail(`column ${selector}: no tooltip on entry ${i + 1}`);
      const bad = await run(`${spots}.filter(({ n, x, y }, j) => Math.abs(j - ${i}) === 1 && !n.contains(document.elementFromPoint(x, y))).map(({ n }) => window.__c.name(n))`);
      for (const n of bad) fail(`column ${selector}: the tooltip of entry ${i + 1} covers ${n}`);
    }
  });
  // The first control that can be reached by pointer and by Tab. It is kept as window.__control.
  const pick = (selector) => run(`(async () => {
    for (const n of document.querySelectorAll(${JSON.stringify(selector)})) {
      if (n.disabled || n.tabIndex < 0 || !n.getClientRects().length) continue;
      n.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      await ${frames};
      const r = n.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (!n.contains(document.elementFromPoint(x, y))) continue;
      window.__control = n;
      return { x, y };
    }
    return null;
  })()`);
  const tab = () => timed('Tab and redraw', async () => {
    await away();
    await run(frames);
    for (let i = 0; i < 200; i++) {
      await key('Tab', 9);
      if (await run('document.activeElement === window.__control')) {
        const bad = await shown();
        return bad && fail(`Tab: ${bad}`);
      }
    }
    return fail('Tab never got there');
  });
  const redraw = () => timed('Tab and redraw', () => run(`(async () => {
    const { redraw } = await import('/state.js');
    for (const part of ['page', 'people', 'list', 'health']) redraw(part);
    await new Promise((done) => setTimeout(done, 200));
  })()`));
  // Pointer onto the tooltip keeps it; Escape closes it and nothing else.
  const reach = (scope, what) => timed('reach and Escape', async () => {
    await away();
    const [at] = await run(`window.__c.points(${JSON.stringify(scope)}, 1)`);
    if (!at) return;
    await mouse(at.x, at.y);
    if (await shown() === 'no tooltip') return fail(`${what}pointer: no tooltip`);
    const of = await run('window.__c.name(document.querySelector("[aria-describedby~=tip]"))');
    const to = await run('(() => { const r = window.__c.tip().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
    for (let i = 1; i <= 6; i++) await mouse(at.x + (to.x - at.x) * i / 6, at.y + (to.y - at.y) * i / 6);
    await wait(300);
    if (!await run('!!window.__c.tip()')) fail(`${what}the tooltip closes on the way to it from ${of}`);
    await run('window.__c.open = document.querySelectorAll(".layer.open, .menu:not(.out)").length, window.__c.focus = document.activeElement');
    await key('Escape', 27);
    if (await run('!!window.__c.tip()')) fail(`${what}Escape does not close the tooltip of ${of}`);
    const after = await run('document.querySelectorAll(".layer.open, .menu:not(.out)").length === window.__c.open && document.activeElement === window.__c.focus');
    if (!after) fail(`${what}Escape on a tooltip closed or moved something else`);
  });
  const held = () => timed('held touch', async () => {
    await away();
    // Before the places are measured: a coarse pointer gets larger controls.
    await page('Emulation.setTouchEmulationEnabled', { enabled: true });
    const at = await run(`(() => {
      for (const p of window.__c.points('body', 40)) {
        const n = document.elementFromPoint(p.x, p.y).closest('button');
        if (!n || !window.__c.tipped(n)) continue;
        window.__c.pressed = 0;
        n.addEventListener('click', () => window.__c.pressed++);
        return { ...p, name: window.__c.name(n) };
      }
      return null;
    })()`);
    if (!at) return;
    await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    const tipped = await until('() => window.__c.tip()', 3000);
    await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await wait(100);
    if (!tipped) fail(`a held touch shows no tooltip on ${at.name}`);
    if (await run('window.__c.pressed')) fail('a held touch presses the button');
    await page('Emulation.setTouchEmulationEnabled', { enabled: false });
  });
  const load = async (to = link, sign = ready) => {
    await goto(to);
    await run(HELPERS);
    if (!await until(`() => document.querySelector(${JSON.stringify(sign)})`, 5000)) fail(`is not drawn: no ${sign}`);
    await run('document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 300)))');
  };
  const windows = async () => {
    // Scrolled away or not: opening one moves the page, and the list must stay the same.
    const openers = `[...document.querySelectorAll(${JSON.stringify(OPENERS)})].filter((n) => n.checkVisibility({ visibilityProperty: true }))`;
    const count = await run(`${openers}.length`);
    for (let i = 0; i < count; i++) {
      // The header's own windows are the same on every page: each is opened once at each width.
      const id = await run(`${openers}[${i}]?.id`);
      if (FRAME.includes(id)) {
        if (framed.has(`${size.width} ${id}`)) continue;
        framed.add(`${size.width} ${id}`);
      }
      const at = await run(`(async () => {
        ${openers}[${i}]?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        await ${frames};
        // Only now: a refresh of the page may have put a new one in its place.
        const n = ${openers}[${i}];
        if (!n) return { gone: true };
        const r = n.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const top = document.elementFromPoint(x, y);
        return { x, y, name: window.__c.name(n), covered: n.contains(top) ? null : top ? 'under ' + window.__c.name(top) : 'off the screen' };
      })()`);
      if (at.gone || at.covered) { fail(at.gone ? `opener ${i + 1} of ${count} is gone` : `cannot be pressed: ${at.name}, ${at.covered}`); continue; }
      await mouse(at.x, at.y);
      await mouse(at.x, at.y, 'mousePressed', { button: 'left', clickCount: 1 });
      await mouse(at.x, at.y, 'mouseReleased', { button: 'left', clickCount: 1 });
      const scope = await until(`() => document.querySelector('.menu:not(.out)') ? '.menu:not(.out)'
        : document.querySelector('.layer.open') ? '.layer.open' : null`, 600);
      // Beside a wide thread its details stand open already.
      if (!scope && id === 'tv-info-btn' && size.width > 1000) continue;
      if (!scope) { fail(`opens nothing: ${at.name}`); continue; }
      opened++;
      await settled();
      const what = `in the window of ${at.name}: `;
      await audit(scope, what);
      await covering(scope, what);
      await axe(scope, what);
      await hover(scope, what, 4);
      await reach(scope, what);
      for (let n = 0; n < 3 && await run('!!document.querySelector(".layer.open, .menu:not(.out)")'); n++) {
        await key('Escape', 27);
        await wait(300);
      }
      if (!await run(`location.pathname.endsWith(${JSON.stringify('/' + link.split('?')[0])}) && !document.querySelector(".layer.open, .menu:not(.out)")`)) await load();
    }
  };
  // The control under the pointer goes away: the tooltip goes with it.
  const stale = async () => {
    await away();
    const at = await pick('.msg .idchip');
    if (!at) return fail('stale case: no message id to point at');
    await mouse(at.x, at.y);
    if (await shown() === 'no tooltip') return fail('stale case: no tooltip on the message id');
    await run('window.__c.first = location.pathname');
    await key('j', 74, 0, 'j');
    if (!await until('() => location.pathname !== window.__c.first', 2000)) return fail('stale case: j did not change the thread');
    await wait(400);
    if (await run('!!window.__c.tip() && !window.__c.place()') !== false) fail('stale case: the tooltip stays without its control');
    return load();
  };

  // A question renames the open thread: the title follows without a reload, and one being typed is left alone.
  const follows = async () => {
    const ask = (name) => run(`(async () => {
      await fetch('/api/thread-update', { method: 'POST', body: JSON.stringify({ threadId: 180, name: '${name}' }) });
      window.murmurDemo.post(180, 'api-lead', '${name}', {}, { kind: 'question' });
    })()`);
    const titled = async (name, what) => {
      const is = `() => document.querySelector('#tv-title .tv-t')?.textContent === '${name}'`;
      // The page asks for the name at most every 8 s, and every 10 s by itself.
      if (!await until(is, 9000)) fail(`${what}: the title does not say ${name}`);
    };
    await ask('Which port now?');
    await titled('Which port now?', 'a question renamed the thread');
    await load();
    await run('document.querySelector("#tv-edit").click(); document.querySelector(".tv-rename").value = "Half typ"');
    await ask('Which host now?');
    await wait(500);
    if (await run('document.querySelector(".tv-rename")?.value') !== 'Half typ') fail('a title being edited is not left alone');
    await key('Escape', 27);
    await titled('Which host now?', 'after the edit is given up');
  };
  // A long team name, a waiting count and a kind in one row: no badge is cut, and nothing is wider than its row.
  const rows = async () => {
    await run(`fetch('/api/groups', { method: 'POST', body: JSON.stringify({ action: 'rename', name: 'team-api', to: '${LONG_TEAM}' }) }).then(() => 0)`);
    await load('chat', '#threadlist .badge.grp');
    const { full, bad } = await run(`(() => {
      const all = [...document.querySelectorAll('#threadlist [role=option]')];
      const full = all.filter((row) => row.querySelector('.tags .badge.ink') && row.querySelector('.badge.grp')?.textContent === '@${LONG_TEAM}'
        && row.querySelector('.tags [class*="k-"]')).length;
      const bad = all.flatMap((row) => {
        const edge = row.getBoundingClientRect().right + 0.5;
        return [...[...row.querySelectorAll('.badge:not(.plus)')].filter((n) => !n.hidden
          && (n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().left < n.parentNode.getBoundingClientRect().left - 0.5))
          .map((n) => 'cut: ' + window.__c.name(n)),
        ...[...row.querySelectorAll('*')].filter((n) => n.checkVisibility() && n.getBoundingClientRect().right > edge).map((n) => 'wider: ' + window.__c.name(n))];
      });
      return { full, bad };
    })()`);
    if (!full) fail('rows: none with the long team, a waiting count and a kind');
    for (const what of bad) fail(`rows: ${what}`);
    // Beside a long team, the word a search found stays in sight, in front of the fade.
    await load('chat?list=threads&show=all&words=limit', '#threadlist .row-prev.hit mark');
    const lost = await run(`[...document.querySelectorAll('#threadlist .row-prev.hit')].filter((n) => n.parentNode.querySelector('.grp'))
      .map((n) => n.querySelector('mark')).filter((m) => m.getBoundingClientRect().left > m.parentNode.getBoundingClientRect().right - 24)
      .map((m) => m.closest('[role=option]').textContent.slice(0, 40))`);
    for (const what of lost) fail(`rows: the word found is out of sight: ${what}`);
    // A row slides aside under the pointer: the tooltip of its count goes along.
    await away();
    const counts = await run(`[...document.querySelectorAll('#threadlist .count-l')].slice(0, 2).map((n) => n.getBoundingClientRect())
      .map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))`);
    for (const { x, y } of counts) {
      await mouse(x, y);
      const got = await shown();
      if (got) fail(`rows: after the slide: ${got}`);
    }
  };

  // No badge lies over the count, at any width of the list, also while rows are picked.
  const clear = async () => {
    await load('chat?list=threads&show=all', '#threadlist [role=option] .badge.ink');
    await run(`Promise.all([...document.querySelectorAll('#threadlist [role=option]:has(.badge.ink)')].map((row) =>
      fetch('/api/thread-update', { method: 'POST', body: JSON.stringify({ threadId: Number(row.dataset.id), archived: true }) }))).then(() => 0)`);
    for (const width of [320, 390, 1024, 1440]) {
      await page('Emulation.setDeviceMetricsOverride', { ...size, width, deviceScaleFactor: 1, mobile: false });
      await load('chat?list=threads&show=all', '#threadlist [role=option] .badge.ink');
      let tall = null;
      for (const picking of [false, true]) {
        if (picking) await run(`document.querySelector('#threadlist .chk').click()`);
        // A picked row slides to its indent: measured once it stands.
        await settled();
        const { both, over, high } = await run(`${frames}.then(() => {
          const rows = [...document.querySelectorAll('#threadlist [role=option]')];
          const lies = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
          return { both: rows.filter((row) => row.querySelector('.tags .badge.ink') && row.textContent.includes('Archived')).length,
            high: rows.map((row) => row.offsetHeight).join(' '),
            over: rows.flatMap((row) => [...row.querySelectorAll('.row-bot .badge')].filter((n) => n.checkVisibility()
              && lies(n.getBoundingClientRect(), row.querySelector('.count-l').getBoundingClientRect())).map((n) => window.__c.name(n))) };
        })`);
        if (!both) fail(`rows: at ${width}: no archived row that waits`);
        for (const what of over) fail(`rows: at ${width}${picking ? ' while picking' : ''}: lies over the count: ${what}`);
        if (tall !== null && high !== tall) fail(`rows: at ${width}: picking changes their height`);
        tall = high;
      }
    }
    await page('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false });
  };

  const shot = async (name) => {
    if (!SHOTS) return;
    for (const theme of DARK.includes(name) ? ['light', 'dark'] : ['light']) {
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      await away();
      await settled();
      const { data } = await page('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS, `${name}-${size.width}${theme === 'dark' ? '-dark' : ''}.png`), Buffer.from(data, 'base64'));
    }
  };
  const press = async (selector) => {
    const found = await until(`() => { const n = [...document.querySelectorAll(${quoted(selector)})].find((x) => window.__c.seen(x));
      n?.click(); return !!n; }`, 3000);
    if (!found) fail(`nothing to press: ${selector}`);
  };
  // Enter goes down on it and repeats, as from a key that is held.
  const hold = async (selector) => {
    await run(`document.querySelector(${quoted(selector)}).focus()`);
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    for (const autoRepeat of [false, true, true, true]) await page('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', autoRepeat });
    await page('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  };
  // A press that loads another document: it gets the same start as a page that is gone to.
  const leave = async (selector) => {
    const loaded = new Promise((done) => {
      const l = (m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { listeners.delete(l); done(); } };
      listeners.add(l);
    });
    await press(selector);
    await loaded;
    await run(HELPERS);
  };
  // What is pressed changes before the release: the press counts all the same, and the change is drawn right after it.
  const changing = async (part, selector) => {
    const left = { button: 'left', clickCount: 1 };
    const space = (type) => page('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, ...(type === 'keyDown' ? { text: ' ' } : {}) });
    const finger = (type, points) => page('Input.dispatchTouchEvent', { type, touchPoints: points });
    const ways = { 'the mouse': [(at) => mouse(at.x, at.y, 'mousePressed', left), (at) => mouse(at.x, at.y, 'mouseReleased', left)],
      'the space bar': [() => space('keyDown'), () => space('keyUp')],
      'a finger': [(at) => finger('touchStart', [at]), () => finger('touchEnd', []), 100] };
    const press = async (way, down, up, ms) => {
      const at = await run(`(() => { const n = [...document.querySelectorAll(${quoted(selector)})].find((x) => window.__c.seen(x)); if (!n) return null;
        window.__pressed = n; window.__clicks = 0; n.addEventListener('click', () => window.__clicks++);
        n.scrollIntoView({ block: 'center', behavior: 'instant' }); n.focus();
        const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (!at) { fail(`nothing to press: ${selector}`); return false; }
      const since = Date.now();
      await down(at);
      await run(changes(part));
      await wait(ms);
      await up(at);
      const long = Date.now() - since >= 500;
      const clicked = await until('() => window.__clicks === 1', 600);
      const drawn = await until('() => !window.__pressed.isConnected', 600);
      if (await run(`!!document.querySelector('.menu:not(.out)')`)) await key('Escape', 27);
      await wait(300);
      // A finger held that long shows the tooltip and presses nothing, which a busy computer can make of a short one.
      if (way === 'a finger' && long && !clicked) return true;
      if (!clicked) fail(`a press with ${way} on ${selector} is lost when it changes`);
      if (!drawn) fail(`the change is not drawn after a press with ${way} on ${selector}`);
      return false;
    };
    for (const [way, [down, up, ms = 300]] of Object.entries(ways)) {
      let tries = 5;
      while (await press(way, down, up, ms)) if (!--tries) { fail(`every press with ${way} on ${selector} took too long`); break; }
    }
  };
  // A handle out of sight, as on a phone, is left alone.
  const tap = async (selector) => {
    const at = await run(`(() => { const r = document.querySelector(${quoted(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const drag = async (selector, by) => {
    const at = await run(`(() => { const n = document.querySelector(${quoted(selector)}); if (!n?.checkVisibility()) return null;
      const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!at) return;
    const held = { button: 'left', buttons: 1, clickCount: 1 };
    await mouse(at.x, at.y);
    await mouse(at.x, at.y, 'mousePressed', held);
    for (let i = 1; i <= 4; i++) await mouse(at.x + Number(by) * i / 4, at.y, 'mouseMoved', held);
    await mouse(at.x + Number(by), at.y, 'mouseReleased', held);
  };
  // A click with Cmd or Ctrl on a link of the drawing is the browser's own: the page stays, the link opens beside it.
  const newTab = async (selector) => {
    const found = await until(`() => { for (const a of document.querySelectorAll(${quoted(selector)})) {
      const r = a.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (a.contains(document.elementFromPoint(x, y))) return { x, y, href: a.getAttribute('href'), here: location.pathname };
    } return null; }`, 3000);
    if (!found) return fail(`nothing to click: ${selector}`);
    const held = { button: 'left', clickCount: 1, modifiers: process.platform === 'darwin' ? 4 : 2 };
    await mouse(found.x, found.y);
    await mouse(found.x, found.y, 'mousePressed', { ...held, buttons: 1 });
    await mouse(found.x, found.y, 'mouseReleased', held);
    let tab;
    for (let left = 80; !tab && left > 0; left--) {
      await wait(25);
      tab = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'page' && t.url.endsWith(found.href));
    }
    if (tab) await send('Target.closeTarget', { targetId: tab.targetId }); else fail(`no new tab for ${found.href}`);
    if (await run('location.pathname') !== found.here) fail(`the click with a key held left ${found.here}`);
  };
  const reachState = async ([name, , , steps, into]) => {
    await load();
    for (const step of steps) {
      if (step.startsWith('go:')) await load(await run(step.slice(3)), 'main');
      else if (step.startsWith('run:')) await run(step.slice(4));
      else if (step === 'reload:') await load(null, 'main');
      else if (step.startsWith('init:')) await page('Page.addScriptToEvaluateOnNewDocument', { source: step.slice(5) });
      else if (step.startsWith('press:')) await press(step.slice(6));
      else if (step.startsWith('hold:')) await hold(step.slice(5));
      else if (step.startsWith('leave:')) await leave(step.slice(6));
      else if (step.startsWith('size:')) await page('Emulation.setDeviceMetricsOverride', { ...size, width: Number(step.slice(5)), deviceScaleFactor: 1, mobile: false });
      else if (step.startsWith('drag:')) await drag(...step.slice(5).split(' '));
      else if (step.startsWith('newtab:')) await newTab(step.slice(7));
      else if (step.startsWith('tap:')) await tap(step.slice(4));
      else if (step.startsWith('changing:')) await changing(...step.slice(9).split(/ (.*)/, 2));
      else if (step.startsWith('key:')) await key(step.slice(4), { ArrowDown: 40 }[step.slice(4)]);
      else if (step === 'touch:') await page('Emulation.setTouchEmulationEnabled', { enabled: true });
      else if (step.startsWith('no:')) {
        if (await run(`[...document.querySelectorAll(${quoted(step.slice(3))})].some((n) => window.__c.seen(n))`)) fail(`shows ${step.slice(3)}`);
      }
      // Beside a wide thread the details stand open already.
      else if (step === '#tv-info-btn') { if (!await run('!!document.querySelector("#tv-info:not([inert])") && innerWidth >= 1280')) await press(step); }
      else if (!await until(`() => document.querySelector(${quoted(step)})`, 3000)) fail(`is not drawn: no ${step}`);
    }
    await wait(400);
    // A list opened over a thread uses the height it may have, and shows where it is cut off all the same.
    const cut = await run(`(() => {
      const list = document.querySelector('.tv-pop');
      if (!list || list.scrollHeight <= list.clientHeight + 1) return '';
      if (list.clientHeight < innerHeight * 0.7 - 1) return 'is cut off with room below it';
      return getComputedStyle(list).backgroundAttachment.startsWith('local') ? '' : 'does not show that it is cut off';
    })()`);
    if (cut) fail(`the list over the thread ${cut}`);
    if (into) await run(`document.querySelector(${JSON.stringify(into)})?.scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await settled();
    const scope = await run(`document.querySelector('.layer.open') ? '.layer.open' : 'body'`);
    await audit(scope, '');
    await axe(scope === 'body' ? 'html' : scope, '');
    await shot(name);
    await covering(scope, '');
  };

  try {
    await page('Log.enable');
    await page('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: onlyEdges(size) });
    await page('Emulation.setTouchEmulationEnabled', { enabled: onlyEdges(size) });
    if (size.text) await page('Page.setFontSizes', { fontSizes: { standard: size.text } });
    await page('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page('Page.addScriptToEvaluateOnNewDocument', { source: quiet });
    if (state) {
      await reachState(state);
      for (const e of new Set(errors)) fail(`console error: ${e}`);
      failed.push(...wrong.map((w) => `${where}: ${w}`));
      return `${wrong.length ? 'FAIL' : 'ok  '} ${where}${wrong.map((w) => `\n       ${w}`).join('')}`;
    }
    await timed('load', load);
    if (onlyEdges(size)) {
      const text = await run('parseFloat(getComputedStyle(document.documentElement).fontSize)');
      if (text !== (size.text ?? 16)) fail(`the text is ${String(text)} px`);
      await settled();
      await edges('body', '');
      failed.push(...wrong.map((w) => `${where}: ${w}`));
      return `${wrong.length ? 'FAIL' : 'ok  '} ${where}${wrong.map((w) => `\n       ${w}`).join('')}`;
    }
    await audit('body', '');
    await axe('html', '');
    await hover('body', '', 10);
    if (await run('!!window.__c.tip()')) await axe('#tip, [aria-describedby~="tip"]', 'with a tooltip open: ');
    await reach('body', '');
    for (const selector of ['.main > main :is([data-tip], .icon-btn[aria-label])', '#theme-btn']) {
      let at = await pick(selector);
      if (!at) continue;
      await away();
      await mouse(at.x, at.y);
      const bad = await shown();
      if (bad) fail(`pointer: ${bad}`);
      // The keyboard is checked on the wide window, a held finger on the phone's width.
      if (size.width > 1000) await tab();
      await redraw();
      at = await pick(selector);
      await away();
      if (at) await mouse(at.x, at.y);
      const after = at ? await shown() : 'the control is gone';
      if (after) fail(`pointer after a redraw: ${after}`);
    }
    if (link === 'chat/t180' && size.width > 1000) await stale();
    if (link === 'chat' && size.width > 1000) await column('.rail a[data-tip]');
    if (size.width < 1000) await held();
    // These scroll through the page, so they come last.
    await run('document.querySelector("main [data-tip]")?.scrollIntoView({ block: "center", behavior: "instant" })');
    for (let i = 0; i < 20 && await run('window.__c.further()'); i++) await hover('main', 'further down: ', 5);
    await covering('body', '');
    await load();
    await windows();
    if (link === 'chat/t180') await follows();
    if (link === 'chat') {
      // Chat remembers the list, so this comes after everything else.
      await rows();
      if (size.width > 1000) await clear();
      await load('chat?list=people', '.peer');
      await audit('body', 'in People: ');
      await axe('html', 'in People: ');
      if (size.width > 1000) await column('.peer');
      await covering('body', 'in People: ');
    }
    for (const e of new Set(errors)) fail(`console error: ${e}`);
  } catch (e) {
    fail(`could not be checked: ${e.message}`);
  } finally {
    listeners.delete(listen);
    await close();
  }
  failed.push(...wrong.map((w) => `${where}: ${w}`));
  return `${wrong.length ? 'FAIL' : 'ok  '} ${where}${wrong.map((w) => `\n       ${w}`).join('')}`;
}

const started = Date.now();
let opened = 0;
const jobs = SIZES.flatMap((size) => [...(size.width === 1024 ? [] : PAGES.map((p) => [size, p])),
  ...STATES.map((s) => [size, [s[1], s[1].split(/[/?]/)[0], s[2]], s])]);
const over = STATES.find(([name]) => name === 'thread-commits-all');
const whole = STATES.find(([name]) => name === 'answers-whole');
jobs.push([{ width: 320, height: 700 }, [whole[1], whole[1], whole[2]], whole]);
jobs.push([BETWEEN, [over[1], 'chat', over[2]], over], ...PAGES.flatMap((p) => [[NARROW, p], [BIG, p]]));
// The window of a handoff and the Entire page are pictured on the narrowest phones too.
if (SHOTS) jobs.push(...STATES.filter(([name]) => /^(handoff|entire-(quiet|review|unlooked|search))/.test(name)).map((s) => [NARROW, [s[1], s[1].split(/[/?]/)[0], s[2]], s]));
await withChrome('murmur-ui-check-', async (bus) => {
  const done = [];
  let next = 0;
  const noticed = notices(bus);
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < jobs.length) {
      const i = next++;
      done[i] = await check(bus, ...jobs[i]);
    }
  }));
  await noticed;
  console.log(done.join('\n'));
}, 60);
console.log(`NO_TIP:${NO_TIP.map(([selector, reason], i) => `\n  ${selector}: ${reason} (${String(covered[i].size)})`).join('') || ' empty'}`);
console.log(`axe-core findings: ${String(findings.size)}${[...findings].map(([f, at]) => `\n  ${f} (first: ${at})`).join('')}`);
console.log(`time spent, added over the eight: ${Object.entries(spent).map(([k, ms]) => `${k} ${(ms / 1000).toFixed(1)} s`).join(', ')}`);
console.log(`${String(PAGES.length)} pages at ${SIZES.map((s) => s.width).join(' and ')} px, ${String(opened)} windows and menus, in ${((Date.now() - started) / 1000).toFixed(1)} s`);
if (failed.length) {
  console.error(`${String(failed.length)} failed:\n${failed.join('\n')}`);
  process.exitCode = 1;
}
