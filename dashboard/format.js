/* Times, names, plurals and subjects. */
import { h } from './dom.js';
import { state } from './state.js';

const NF = new Intl.NumberFormat('en');
export const fmtN = (n) => NF.format(n);
export const KINDS = ['decision', 'pivot', 'action', 'question', 'answer', 'status', 'blocker', 'fyi'];
export const VERDICTS = ['agree', 'disagree', 'info', 'choice'];
const RTF = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
export const DATE_SHORT = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });
export const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
export const DATE_FULL = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' });
export const now = () => Date.now() + state.skew;
export function rel(ts, withSec) {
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
export function timeEl(ts, cls, withSec) {
  return h('time', { class: 'rt ' + (cls || ''), 'data-t': ts, 'data-s': withSec ? 1 : null, tip: DATE_FULL.format(ts), datetime: new Date(ts).toISOString(),
    text: rel(ts, withSec) });
}
export function refreshTimes() {
  document.querySelectorAll('[data-t]').forEach((n) => { n.textContent = rel(Number(n.dataset.t), n.dataset.s === '1'); });
}
/** "2h ago", "just now", "yesterday", "on Dec 3". */
/** A time of an earlier visit: "18:40", "yesterday 18:40", or with its date. */
export function momentOf(ts) {
  const day = (d) => new Date(d).toDateString();
  const when = day(ts) === day(now()) ? '' : day(ts) === day(now() - 86400000) ? 'yesterday ' : DATE_SHORT.format(ts) + ' ';
  return when + TIME.format(ts);
}
export function ago(ts) {
  const r = rel(ts);
  if (r === 'now') return 'just now';
  if (r === 'yesterday') return r;
  return /^\d+[mhd]$/.test(r) ? r + ' ago' : 'on ' + r;
}
export const folderOf = (cwd) => (cwd ? (String(cwd).split(/[\\/]/).filter(Boolean).pop() || '/') : '');
export const machineOf = (m) => (m ? String(m).replace(/\.(lan|local)$/i, '') : '');
const shortPath = (p) => { const seg = p.split('/').filter(Boolean); return seg.length > 2 ? '\u2026/' + seg.slice(-2).join('/') : p; };
/** A thread's name, or its opening line with a leading label split off into a chip: "INFO: x" -> [INFO] x. */
const LABEL = /^(?:(INFO|AGREE|DISAGREE|CHOICE(?: [^\s:,-]+)?)(?:\s*[:,-]\s*|\s+)|([A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+){0,2}):\s+|(QUEUE \d+\/\d+(?: \([^)]*\))?)\s*[:,-]\s*)(?=\S)/;
export function subjectParts(name, first) {
  if (name) return { prefix: null, text: name, full: name };
  const raw = String(first || '').trim();
  const m = LABEL.exec(raw);
  const rest = (m ? raw.slice(m[0].length) : raw).replace(/(?:~|\/)[\w.@+~-]+(?:\/[\w.@+~-]+)+/g, shortPath);
  return { prefix: m ? (m[1] || m[2] || m[3]) : null, text: rest, full: raw };
}
export const peerOf = (handle) => state.peerMap.get(handle);
export function nameOf(handle) {
  const p = peerOf(handle);
  if (p && p.isOwner) return 'You';
  return (p && p.display) || handle;
}
export function initials(handle) {
  const p = peerOf(handle);
  const words = String((p && p.display) || handle).split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || '?').slice(0, 2).toUpperCase();
}
// The broker cuts a message's line at 100 characters and a thread's name at 120.
const asLine = (s) => String(s || '').trim().slice(0, 100).trim();
/** The line under a title: the last message, or who is in the thread where that would only say the title again. */
export function lineUnder(title, latest, people) {
  const said = asLine(latest && latest.firstLine);
  if (said && said !== asLine(title)) return nameOf(latest.sender) + ': ' + latest.firstLine;
  return people.filter((x) => x !== state.owner).concat(people.filter((x) => x === state.owner)).map(nameOf).join(', ');
}
export const isArchived = (hd) => !!(peerOf(hd) && peerOf(hd).archived);
export const plural = (n, one, many) => fmtN(n) + ' ' + (n === 1 ? one : many);
export const urlOf = (address) => { try { return new URL(address); } catch (_) { return {}; } };
/** Whether others on the way can read what goes there: http, and not to this computer. */
export const openToAll = (address) => urlOf(address).protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(urlOf(address).hostname);
/** Who reads what the assistant is asked, or null where it stays on the network. */
export function companyOf({ provider, model, local }) {
  if (provider === 'local') return null;
  if (local) return 'your own server, through Hummin';
  if (provider === 'hummin') return 'the company behind the Hummin model' + (model ? ': ' + model.split('/')[0] : '');
  return provider === 'codex' ? 'OpenAI' : 'Anthropic';
}
export const PRES_WORD = { busy: 'working', idle: 'idle', online: 'online', offline: 'offline', 'presumed-offline': 'presumed offline' };
export const presWord = (p) => (p.stopped ? 'stopped' : PRES_WORD[p.presence] || p.presence);
const CLIENTS = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', zcode: 'zcode', opencode: 'opencode', hummin: 'Hummin' };
/** A client the way people know it; one not listed as it is. */
export const clientName = (c) => (c ? CLIENTS[c] || c : '');
/** The handle, where the display name does not already say it. */
export const handleApart = (p) => (p.display && p.display !== p.handle ? p.handle : null);
/** The line under a session's name in a list: always the client first. */
export const underName = (p) => [p.isOwner ? 'Owner' : clientName(p.client) || 'Unknown client', handleApart(p)].filter(Boolean).join(' \u00b7 ');
export const PRES_ORDER = { busy: 0, idle: 1, online: 2, 'presumed-offline': 3, offline: 4 };
export const isLive = (p) => p.presence === 'busy' || p.presence === 'idle' || p.presence === 'online';
export function peerSince(p) {
  if (p.presence === 'busy' && p.busySince) return p.busySince;
  if (p.presence === 'idle' && p.idleSince) return p.idleSince;
  if (p.lastActivityAgeMs != null) return now() - p.lastActivityAgeMs;
  return null;
}
// Groups are addressed as @name: the broker resolves a bare name to a peer first, @name always to the group.
export const isGroupName = (n) => n.startsWith('@') || (!state.peerMap.has(n) && state.groups.some((g) => g.name === n));
export function presenceLine(p) {
  const since = peerSince(p);
  const span = () => (now() - since < 86400000 ? rel(since, true) : Math.floor((now() - since) / 86400000) + 'd');
  if (p.presence === 'busy') return 'Working' + (since != null ? ' for ' + span() : '');
  if (p.presence === 'idle') return (p.stopped ? 'Stopped' : 'Idle') + (since != null ? ' for ' + span() : '') + (p.stopped ? ': ' + p.stopped : '');
  if (p.presence === 'online') return 'Online';
  return 'Offline' + (since != null ? ' since ' + DATE_FULL.format(since) : '');
}

/** 4100 as 4.1K, for numbers that are read at a glance. */
export const SHORT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** The whole name, with the handle where a display name stands for it. */
export const fullName = (handle) => (nameOf(handle) === handle ? handle : nameOf(handle) + ' (' + handle + ')');
/** The tooltip of a name: nothing where it would only say the name again. */
export const nameTip = (handle) => (nameOf(handle) === handle ? null : fullName(handle));
/* What a badge means where it stands, one wording on every page. */
export const COMPACTED_SAYS = 'How often its context window was compacted, the older part replaced by a summary. '
  + 'From its CLI\u2019s own record, as of its last report';
export const CONTEXT_SAYS = 'Tokens in its context window at its newest answer, as of its last report';
export const KIND_SAYS = { decision: 'A choice that was made', pivot: 'A change of plan', action: 'Something to do',
  question: 'It asks for an answer', answer: 'It answers a question', status: 'A progress note', blocker: 'Something is stuck',
  fyi: 'For information' };
export const VERDICT_SAYS = { agree: 'The sender agrees', disagree: 'The sender does not agree', choice: 'The sender picked one of the options',
  info: 'Information, neither yes nor no' };
export const STATE_SAYS = { resolved: 'Marked finished; a new message reopens it', archived: 'Hidden from the default list' };
export const WAITING_SAYS = 'Open the next message here that waits for your answer';
export const COUNT_SAYS = 'All messages of this thread';
export const PART_SAYS = 'A full thread goes on in a new one: which part this is';
export const MEASURED_SAYS = 'Counted from what each CLI reports';
export const ESTIMATE_SAYS = 'Worked out from characters, four to a token';
export const GROUP_SAYS = 'Open this group\u2019s page';
export const SESSION_SAYS = 'Open this session\u2019s page';
