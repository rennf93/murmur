/* What a text addresses with @, by the rules of src/tags.ts (one table of cases tests both), and whom that brings in. */

// Fenced blocks first (one nobody closed runs to the end), then inline spans.
const CODE_RE = /(`{3,}|~{3,})[\s\S]*?(?:\1|$)|(`+)[\s\S]*?[^`]\2(?!`)/g;

// Not after a letter, digit, /, . or @ (mail addresses, paths), not before / (package names).
export const TAG_RE = /(?<![\p{L}\p{N}_/.@])@([a-z0-9][a-z0-9-]{0,47})(?![\p{L}\p{N}_/-])/giu;

// A line that starts with > is a quote, and who quotes addresses nobody.
const QUOTE_RE = /^ {0,3}>.*$/gm;

/** The text with its quoted lines and its code blanked, every other character where it was. */
const blank = (part) => ' '.repeat(part.length);
export const outsideCode = (body) => body.replace(QUOTE_RE, blank).replace(CODE_RE, blank);

export function tagsIn(body) {
  return [...new Set([...outsideCode(body).matchAll(TAG_RE)].map((m) => m[1].toLowerCase()))];
}

/** The people a message goes to, with a group that is all among them as its one name. */
export const asGroup = (people, group, members) => (members.length > 1 && members.every((x) => people.includes(x))
  ? ['@' + group, ...people.filter((x) => !members.includes(x))] : people);

const LIVE = ['busy', 'idle', 'online'];
/** Every session an @everyone reaches: now, when it returns, and how many it wakes. */
function announced(peers, mode) {
  const all = peers.filter((p) => !p.isOwner && !p.archived);
  const now = all.filter((p) => LIVE.includes(p.presence)).length;
  return { now, later: all.length - now, wake: mode && mode !== 'push' ? 0 : all.filter((p) => p.presence === 'idle').length };
}
/**
 * What the tags of a text do. team is the group of the thread, to the recipients already listed, out who is out of the
 * thread: a group does not bring those. Gives the sessions the tags add, the numbers of an @everyone or null, and whether any tag reaches somebody.
 */
export function reachOf(text, { peers, groups, owner, team, to = [], out = [], mode }) {
  const membersOf = (name) => (groups.find((g) => g.name === name) || {}).members;
  const known = new Set(peers.filter((p) => !p.isOwner).map((p) => p.handle));
  const asleep = new Set([...peers.filter((p) => p.archived).map((p) => p.handle), ...out]);
  const found = new Set();
  let everyone = null;
  for (const tag of tagsIn(text)) {
    if (tag === 'everyone') everyone = announced(peers, mode);
    const members = membersOf(tag === 'team' ? team : tag);
    if (members) members.filter((h) => !asleep.has(h)).forEach((h) => found.add(h));
    else if (known.has(tag)) found.add(tag);
  }
  // The owner is the sender here, and a listed group brings none of its archived: naming one does.
  found.delete(owner);
  const listed = new Set(to.flatMap((x) => membersOf(x.replace(/^@/, ''))?.filter((h) => !asleep.has(h)) || [x]));
  const added = [...found].filter((h) => !listed.has(h)).sort();
  return { added, everyone, any: found.size > 0 || everyone !== null };
}

/** The part of a text before the caret that is a tag being written: where its @ stands and what follows it, or null. */
export function writing(text, caret) {
  const head = text.slice(0, caret);
  const m = /(?<![\p{L}\p{N}_/.@])@([a-z0-9-]{0,48})$/iu.exec(head);
  if (!m || outsideCode(text)[m.index] !== '@') return null;
  return { at: m.index, typed: m[1].toLowerCase() };
}

/** Where the name around the caret ends: what follows it belongs to the same tag. */
export const tagEnd = (text, caret) => caret + /^[a-z0-9-]*/i.exec(text.slice(caret))[0].length;

/** What taking a name puts in its place: with a space only where a word, a tag or the end of the text follows. */
export const takes = (name, after) => '@' + name + (/^($|[\p{L}\p{N}@])/u.test(after) ? ' ' : '');

/** Whether the caret stands in or after a name that can be tagged as it is: moving there is not writing it. */
export function finished(text, caret, { peers, groups }) {
  const end = tagEnd(text, caret);
  const at = text.lastIndexOf('@', caret - 1);
  const name = text.slice(at + 1, end).toLowerCase();
  return name === 'team' || name === 'everyone' || groups.some((g) => g.name === name)
    || peers.some((p) => !p.isOwner && !p.archived && p.handle === name);
}

/** What the list offers: @team where the thread has a group, @everyone, the people of the thread, then the others. */
export function choices(typed, { peers, groups, team, people }) {
  const here = new Set(people);
  const open = peers.filter((p) => !p.isOwner && !p.archived);
  const session = (p) => ({ name: p.handle, label: p.display || null, peer: p });
  const all = [
    team ? { name: 'team', sub: 'The group @' + team } : null,
    { name: 'everyone', sub: 'Every session' },
    ...open.filter((p) => here.has(p.handle)).map(session),
    ...groups.map((g) => ({ name: g.name, sub: g.description || 'Group', group: g })),
    ...open.filter((p) => !here.has(p.handle)).map(session),
  ];
  // Only names a tag can hold, the one that is what was typed first: Enter takes the first.
  return all.filter((c) => c && tagsIn('@' + c.name)[0] === c.name && (c.name.includes(typed) || (c.label || '').toLowerCase().includes(typed)))
    .sort((a, b) => (b.name === typed) - (a.name === typed));
}
