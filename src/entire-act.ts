// What the owner decides on the Entire page. One press is one request: nothing here is tried twice.

import { COMMIT, OWNER_REPO, ULID, ask, failed, fieldsOf, numberOf, said } from './entire-api.js';
import type { Answer, Failed } from './entire-api.js';
import type { Current, EntirePage, May } from './entire-view.js';

// A merge can take GitHub a while, and ending the question early leaves open whether it was done.
const WRITE_MS = 30_000;
// Entire takes 64 KB.
const TEXT_MAX = 16 * 1024;

const ON_REVIEW = ['approve', 'withdraw', 'request_changes', 'ready', 'merge'] as const;
const ON_FINDING = ['resolve', 'dismiss', 'reopen'] as const;
const STATUS = { resolve: 'resolved', dismiss: 'dismissed', reopen: 'open' } as const;
const NEEDS: Record<(typeof ON_REVIEW)[number], keyof May> = { approve: 'approve', withdraw: 'withdraw', request_changes: 'request', ready: 'ready', merge: 'merge' };

// What the owner saw when they pressed. Any of it can change what the press does.
export interface Seen {
  head: string;
  base: string;
  // Where a merge lands.
  into: string | null;
  // It merges by itself once its gates pass.
  auto: boolean;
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
export type Done = { ok: true; into?: string } | (Omit<Failed, 'why'> & { why: Failed['why'] | 'moved' | 'changed' | 'busy' | 'merging'; head?: string | null });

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
  if (typeof seen.base !== 'string' || (seen.into !== null && typeof seen.into !== 'string') || typeof seen.auto !== 'boolean' || !Array.isArray(seen.beneath) || seen.beneath.some((n) => numberOf(n) === null)) return 'a decision needs what was seen';
  if (text.length > TEXT_MAX) return 'the text is too long';
  if (what === 'request_changes' && text === '') return 'say what has to change';
  if (onFinding && (typeof b.review !== 'string' || !ULID.test(b.review) || typeof b.finding !== 'string' || !ULID.test(b.finding))) return 'which finding?';
  return {
    do: what, owner: b.owner, repo: b.repo, number, text, seen: { head: seen.head, base: seen.base, into: seen.into, auto: seen.auto, beneath: seen.beneath as number[] },
    ...(onFinding ? { review: b.review as string, finding: b.finding as string } : {}),
  };
}

// Entire is asked once more before anything is sent: of all this only the commit goes along with a decision, and not with each.
function differs(d: Decision, { core, beneath, into }: Current): Done | null {
  const { seen } = d;
  if (core.head !== seen.head) return { ...failed('refused', 'the branch moved'), why: 'moved', head: core.head };
  const same = core.base === seen.base && core.auto === seen.auto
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
    if (!(d.do in STATUS) && !before.value.core.may[NEEDS[d.do as keyof typeof NEEDS]]) return failed('refused', 'Entire does not allow this now');
    const got = await send(d, before.value, page);
    if (got.ok) {
      const { mergedBase } = fieldsOf(got.value);
      return { ok: true, ...(typeof mergedBase === 'string' ? { into: said(mergedBase) } : {}) };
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
    page.renew(d.owner, d.repo, d.number);
  }
}
