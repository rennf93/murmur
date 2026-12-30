// What the owner decides on the Entire page. One press is one request: nothing here is tried twice.

import { COMMIT, OWNER_REPO, ULID, ask, failed, fieldsOf, numberOf, said } from './entire-api.js';
import type { Answer, Failed } from './entire-api.js';
import type { Core, Current, EntirePage, May } from './entire-view.js';
import type { ThreadListEntry } from './protocol.js';

// A merge can take GitHub a while, and ending the question early leaves open whether it was done.
export const WRITE_MS = 30_000;
// The session gets it whole, in one message with the line above it.
const TEXT_MAX = 3500;

const ON_REVIEW = ['approve', 'withdraw', 'request_changes', 'ready', 'merge'] as const;
const ON_FINDING = ['resolve', 'dismiss', 'reopen'] as const;
// Opens no gate, so it can merge nothing.
const HARMLESS: ReadonlyArray<Decision['do']> = ['withdraw', 'request_changes', 'reopen'];
const STATUS = { resolve: 'resolved', dismiss: 'dismissed', reopen: 'open' } as const;
const NEEDS: Record<(typeof ON_REVIEW)[number], keyof May> = { approve: 'approve', withdraw: 'withdraw', request_changes: 'request', ready: 'ready', merge: 'merge' };

// What the owner saw when they pressed. Any of it can change what the press does.
export interface Seen {
  head: string;
  base: string;
  // Where a merge lands.
  into: string | null;
  // The changes a merge takes along, by number.
  beneath: number[];
}

export interface Decision {
  do: (typeof ON_REVIEW)[number] | (typeof ON_FINDING)[number];
  owner: string;
  repo: string;
  number: number;
  seen: Seen;
  text: string;
  // Of a finding.
  review?: string;
  finding?: string;
}

// `moved`: the branch has another commit now, or none. `changed`: something else the owner saw is no longer so. `busy`: another
// decision on the same review is under way. In all three nothing was sent, or Entire took nothing. `merging`: it is being merged already.
// `told`: the session that got a message about it, null when murmur does not know one.
export type Done = { ok: true; into?: string; told?: string | null } | (Omit<Failed, 'why'> & { why: Failed['why'] | 'moved' | 'changed' | 'busy' | 'merging'; head?: string | null });

// Words say what is wrong with it.
export function decisionOf(body: unknown): Decision | string {
  const b = fieldsOf(body);
  const what = [...ON_REVIEW, ...ON_FINDING].find((d) => d === b.do);
  const number = numberOf(b.number);
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  const seen = fieldsOf(b.seen);
  const onFinding = what !== undefined && what in STATUS;
  if (what === undefined) return 'do must be one of ' + [...ON_REVIEW, ...ON_FINDING].join(', ');
  if (typeof b.owner !== 'string' || typeof b.repo !== 'string' || !OWNER_REPO.test(b.owner + '/' + b.repo) || number === null) return 'a decision needs an owner, a repository and a number';
  if (typeof seen.head !== 'string' || !COMMIT.test(seen.head)) return 'a decision needs the whole commit it is about';
  if (typeof seen.base !== 'string' || (seen.into !== null && typeof seen.into !== 'string') || !Array.isArray(seen.beneath) || seen.beneath.some((n) => numberOf(n) === null)) return 'a decision needs what was seen';
  if (text.length > TEXT_MAX) return 'the text is too long';
  if (what === 'request_changes' && text === '') return 'say what has to change';
  if (onFinding && (typeof b.review !== 'string' || !ULID.test(b.review) || typeof b.finding !== 'string' || !ULID.test(b.finding))) return 'which finding?';
  return {
    do: what, owner: b.owner, repo: b.repo, number, text, seen: { head: seen.head, base: seen.base, into: seen.into, beneath: seen.beneath as number[] },
    ...(onFinding ? { review: b.review as string, finding: b.finding as string } : {}),
  };
}

// Entire is asked once more before anything is sent: of all this only the commit goes along with a decision, and not with each.
function differs(d: Decision, { core, beneath, into }: Current): Done | null {
  const { seen } = d;
  if (core.head !== seen.head) return { ...failed('refused', 'the branch moved'), why: 'moved', head: core.head };
  const same = core.base === seen.base
    && (d.do !== 'merge' || (into !== null && into === seen.into && beneath!.map((c) => c.number).join() === seen.beneath.join()));
  return same ? null : { ...failed('refused', 'it changed since you looked'), why: 'changed' };
}

function send(d: Decision, { repoId, region }: Current, page: EntirePage): Promise<Answer<unknown>> {
  const set = { ...page.set, limitMs: page.set.limitMs ?? WRITE_MS };
  const at = '/api/v1/repos/' + repoId + '/changes/' + String(d.number);
  const { head } = d.seen;
  switch (d.do) {
    case 'approve':
    case 'withdraw':
    case 'request_changes':
      return ask(at + '/approvals', { region, method: 'POST', body: { event: d.do, expected_head_sha: head, ...(d.text === '' ? {} : { body: d.text }) } }, set);
    case 'ready':
      return ask(at, { region, method: 'PATCH', body: { ready_for_review: true } }, set);
    case 'merge':
      return ask(at + '/merge', { region, method: 'POST', body: { expectedHeadSha: head } }, set);
    default:
      return ask(at + '/reviews/' + d.review! + '/comments/' + d.finding!, { region, method: 'PATCH', body: { status: STATUS[d.do], status_reason: d.text === '' ? null : d.text } }, set);
  }
}

const SAID: Record<(typeof ON_REVIEW)[number], string> = { approve: 'Approved', withdraw: 'Approval withdrawn', request_changes: 'Changes requested', ready: 'Marked ready for review', merge: 'Merged' };

// The session that made the newest commit hears of it: in an open thread that names a commit of its own, else in its direct channel.
// Only what the owner wrote and names murmur has checked go in: an @ in a title from Entire would wake somebody.
async function tellMaker(page: EntirePage, d: Decision, { branch, pr }: Core): Promise<string | null> {
  const commits = await page.commits(d.owner, d.repo, branch);
  const made = page.review(d.owner, d.repo, d.number).value?.made;
  const to = commits.flatMap((c) => c.sessions)[0] ?? (made !== undefined && 'list' in made ? made.list.find((m) => m.handle !== null)?.handle : null) ?? null;
  if (to === null) return null;
  const naming = new Set(commits.filter((c) => c.sessions.includes(to)).flatMap((c) => c.threads.filter((t) => t.named).map((t) => t.threadId)));
  const open = naming.size === 0 ? null : await page.murmur<ThreadListEntry[]>({ type: 'threads', participant: to, filter: 'open', limit: 50 });
  const what = d.owner + '/' + d.repo + ' ' + (pr === null ? 'change ' + String(d.number) : 'pull request ' + String(pr));
  const sent = await page.murmur({
    type: 'send', threadId: open?.find((t) => naming.has(t.threadId))?.threadId ?? null, to: [to],
    // A status wakes nobody. Changes are for somebody to make.
    kind: d.do === 'request_changes' ? 'action' : 'status', references: [what, d.seen.head.slice(0, 7)],
    body: SAID[d.do as keyof typeof SAID] + ' on Entire: ' + what + ' at ' + d.seen.head.slice(0, 7) + '.' + (d.text === '' ? '' : '\n\n' + d.text),
  });
  return sent === null ? null : to;
}

export async function decide(page: EntirePage, d: Decision): Promise<Done> {
  // So a double press, or two devices, decide once.
  const name = [d.owner, d.repo, String(d.number)].join('/').toLowerCase();
  if (page.deciding.has(name)) return { ...failed('refused', 'another decision on it is under way'), why: 'busy' };
  page.deciding.add(name);
  try {
    const before = await page.current(d.owner, d.repo, d.number, d.do === 'merge');
    if (!before.ok) {
      const { unsure: _unsure, ...sure } = before;
      return sure;
    }
    const other = differs(d, before.value);
    if (other !== null) return other;
    if (before.value.core.auto && !HARMLESS.includes(d.do)) return failed('refused', 'it merges by itself once its gates pass, so this is decided on Entire');
    if (!(d.do in STATUS) && !before.value.core.may[NEEDS[d.do as keyof typeof NEEDS]]) return failed('refused', 'Entire does not allow this now');
    const got = await send(d, before.value, page);
    if (got.ok) {
      const { mergedBase } = fieldsOf(got.value);
      // Entire has decided: whatever goes wrong from here on is no failure of the decision.
      return { ok: true, ...(typeof mergedBase === 'string' ? { into: said(mergedBase) } : {}), ...(d.do in STATUS ? {} : { told: await tellMaker(page, d, before.value.core).catch(() => null) }) };
    }
    if (got.code === 'merge_pending' || got.code === 'merge_in_progress') return { ...got, why: 'merging' };
    // approval_head_mismatch and merge_head_mismatch: Entire looks at the commit last, so it can have moved since the look above.
    if (!got.code?.endsWith('_head_mismatch')) return got;
    const after = await page.current(d.owner, d.repo, d.number, false);
    if (!after.ok) return { ...got, why: 'moved' };
    const { head } = after.value.core;
    // For a merge the base may be what moved.
    return head === d.seen.head ? { ...got, why: 'changed' } : { ...got, why: 'moved', head };
  } finally {
    page.deciding.delete(name);
    page.renew(d.owner, d.repo, d.number, !(d.do in STATUS));
  }
}
