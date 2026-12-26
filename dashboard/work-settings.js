/* The Commits and search section of Settings: three switches, what murmur knows and why something is missing. */
import { h } from './dom.js';
import { api } from './api.js';
import { plural } from './format.js';
import { toast } from './windows.js';

const SWITCHES = [
  ['commits', 'Commits', 'Looks in the Git folders of your sessions for the commits your threads name. Nothing leaves the computer.'],
  ['brain', 'Search the Entire Brain', 'A search can also read the Entire Brain on this computer. Nothing leaves the computer.'],
  ['online', 'Search Entire online', 'A search can also ask Entire about past sessions and commits. The words of the search go to Entire.'],
];

function paint(ws) {
  const { v, card, kit } = ws;
  ws.drawn = JSON.stringify(v);
  const had = card.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  if (v.remote) {
    card.replaceChildren(kit.row('Commits and search', 'Set it on the computer that runs murmur.', null));
    return;
  }
  const control = ([key, label]) => {
    if (!v.here) return h('span', { class: 'muted', text: v[key] ? 'On' : 'Off' });
    const sw = kit.switchEl(label, v[key], 'Off: murmur does not do this', async (on) => {
      try { ws.v = await api('/api/work', { method: 'POST', body: { [key]: on } }); } catch (e) { toast(e.message, 'err'); }
      paint(ws);
    });
    sw.dataset.k = key;
    return sw;
  };
  const notes = [
    v.here ? null : 'Change these on the computer that runs murmur.',
    v.old ? 'Restart the broker: it is older than this dashboard.' : null,
    v.known === undefined ? null : plural(v.known, 'commit', 'commits') + ' known.',
    v.reason ? 'Last problem: ' + v.reason + '.' : null,
  ].filter(Boolean);
  card.replaceChildren(...SWITCHES.map((one) => kit.row(one[1], one[2], control(one))),
    ...notes.map((text) => h('p', { class: 'set-note', role: 'status', text })));
  if (had) card.querySelector('[data-k="' + had + '"]')?.focus({ preventScroll: true });
}
async function refresh(ws) {
  let v;
  try { v = await api('/api/work'); } catch (e) {
    if (!ws.v) ws.card.replaceChildren(ws.kit.row('Not available', e.message, null));
    return;
  }
  if (JSON.stringify(v) === ws.drawn) return;
  ws.v = v;
  paint(ws);
}
export function workSection(kit) {
  const sec = kit.section('Commits and search');
  const ws = { card: sec.lastChild, kit, v: null, drawn: '' };
  return { sec, refresh: () => refresh(ws) };
}
