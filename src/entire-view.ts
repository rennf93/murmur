// What the Entire page shows: the open reviews, the memories and how the agents use both. Entire is asked only while somebody looks.

import { COMMIT, OWNER_REPO, ULID, ask, failed, fieldsOf, listOf, numberOf, said, tell, timeOf } from './entire-api.js';
import type { Answer, EntireOptions, Failed, Fields } from './entire-api.js';
import { foldersOf } from './entire-choose.js';
import { agentsOf } from './entire-agents.js';
import type { Agents, Outgoing } from './entire-agents.js';
import { getPaths } from './config.js';
import { Brain, onlineMemories } from './entire-memories.js';
import type { Chain, Memories, Memory, MemoryQuery, Repositories, Where } from './entire-memories.js';
import type { CommitInfo, CommitsResult, StatusResult } from './protocol.js';
import { findRepos, pooled } from './work.js';
import type { Repo } from './work.js';

const FRESH_MS = 60_000;
const HOUR_MS = 3_600_000;
// The newest memories cost Brain more than a search.
const NEWEST_MS = 600_000;
const QUIET_MS = 14 * 86_400_000;
const KEPT = 40;
const PAGES = 10;
// shortcut: so many reviews are looked at one by one, those in progress first; more when somebody has more of them open.
const LOOKED = 100;
const LOOKS_AT_ONCE = 6;
const UPDATES = /^(?:dependabot|renovate)\//;
const GOOD = ['success', 'neutral', 'skipped'];

export interface Asked<T> {
  // Null until the first answer.
  value: T | null;
  at: number | null;
  asking: boolean;
  // Why the last try brought no new answer.
  trouble?: Pick<Failed, 'why' | 'text'>;
}

export interface ReviewRow {
  owner: string;
  repo: string;
  // On Entire; the pull request has a number of its own.
  number: number;
  pr: number | null;
  title: string;
  branch: string;
  code: boolean;
  readiness: 'ready' | 'in_review' | 'none' | 'unknown';
  conflict: 'clean' | 'conflicting' | 'unknown';
  at: number;
  // Only when it is not the owner of this dashboard.
  author: string | null;
  group: 'progress' | 'quiet' | 'updates';
  // Nothing but an approval is missing. Null while that is not known: a review nobody looked at is not one that needs nobody.
  approval: boolean | null;
  // Of murmur, that made its commits; none for an update.
  sessions: string[];
}

export interface Reviews {
  // Newest first.
  rows: ReviewRow[];
  failed: Array<{ project: string; text: string }>;
}

export interface Gate {
  key: string;
  state: 'passed' | 'failed' | 'waiting' | 'skipped';
  blocking: boolean;
  // Entire's own words.
  says: string;
  done?: number;
  of?: number;
  // Who approved.
  by?: Array<{ login: string; you: boolean }>;
}

export interface Finding {
  id: string;
  review: string;
  text: string;
  severity: string;
  file: string | null;
  line: number | null;
  status: string;
  reason: string | null;
  by: string;
}

export interface Maker {
  // Null for a session murmur does not know.
  handle: string | null;
  name: string;
  commits: number;
}

// One part of a review: what it holds, or why it could not be asked.
export type Part<T> = { list: T[] } | { trouble: string };

// What this account may do with it now, in Entire's word.
export interface May {
  approve: boolean;
  withdraw: boolean;
  request: boolean;
  ready: boolean;
  merge: boolean;
  memories: boolean;
}

export interface Review {
  owner: string;
  repo: string;
  // What Entire's service knows the repository by, and where it lives.
  repoId: string;
  region: string;
  number: number;
  pr: number | null;
  title: string;
  // Its own page on entire.com; null when Entire names none there.
  url: string | null;
  // A deleted one keeps its name here; '' when Entire names none.
  branch: string;
  base: string;
  status: string;
  // The commit all of this is about; null while there is none.
  head: string | null;
  draft: boolean;
  conflict: 'clean' | 'conflicting' | 'unknown';
  // What stops a merge, the first of them; null when nothing does.
  stop: { why: 'draft' | 'conflict' | 'gate' | 'github'; key?: string } | null;
  // GitHub's own reason to refuse the merge.
  github: string | null;
  gates: Gate[];
  may: May;
  // It merges by itself once its gates pass. Then whatever may open the last gate is decided on Entire.
  auto: boolean;
  // Merging past a gate is only linked.
  past: boolean;
  // Where a merge lands: with others beneath it not on its own base. Null when Entire did not say.
  into: string | null;
  // Merged with it, the lowest first. Null when Entire did not say, or one of them cannot be merged.
  beneath: Array<{ number: number; pr: number | null; title: string }> | null;
  findings: Part<Finding>;
  memories: Part<Memory>;
  made: Part<Maker>;
  commits: number;
  threads: Array<{ threadId: number; label: string }>;
  // Checkpoints of its commits that are only on this computer, and what sends them; null without a checkout here.
  waiting: number | null;
  upload: Outgoing['upload'] | null;
}

export interface Project {
  id: string;
  owner: string;
  region: string;
}

export interface EntirePageOptions extends EntireOptions {
  // The broker, as the dashboard's client reaches it.
  request<T>(msg: object): Promise<T>;
  // An answer came, or a try ended without one.
  changed(part: string): void;
  // murmur's own folder; MURMUR_HOME or ~/.murmur without it.
  home?: string;
  // What one search of Brain in a checkout may take, and how long answers are gathered before they go in.
  brainMs?: number;
  batchMs?: number;
  // How many open reviews of a group are looked at one by one.
  lookMax?: number;
}

// An opened memory: its chain, and where it comes from.
export interface Opened extends Chain {
  // The first line of its commit.
  title: string | null;
  // Of murmur, for the session that wrote it.
  handle: string | null;
  // The open review of its commit's branch, of those the list has.
  review: Pick<ReviewRow, 'owner' | 'repo' | 'number' | 'pr' | 'title'> | null;
}

const keyOf = ({ owner, repo, number }: Pick<ReviewRow, 'owner' | 'repo' | 'number'>): string => (owner + '/' + repo + '/' + String(number)).toLowerCase();

interface Kept {
  value: unknown;
  at: number | null;
  tried: number;
  // How long an answer counts.
  fresh: number;
  asking: boolean;
  // What is being asked is out of date before it comes.
  dated?: boolean;
  trouble?: Pick<Failed, 'why' | 'text'>;
}

interface Look {
  at: number;
  tried: number;
  approval: boolean | null;
  asking: boolean;
}

type Load<T> = (put: (value: T) => void) => Promise<Answer<T>>;

const conflictOf = (v: unknown): ReviewRow['conflict'] => (v === 'clean' || v === 'conflicting' ? v : 'unknown');
const readinessOf = (v: unknown): ReviewRow['readiness'] => (v === 'ready' || v === 'in_review' || v === 'none' ? v : 'unknown');
const troubleOf = ({ why, text }: Failed): Pick<Failed, 'why' | 'text'> => ({ why, text });

function gateOf(gate: Fields, me: string): Gate {
  const word = gate.status === 'evaluated' ? gate.outcome : gate.status;
  const value = fieldsOf(gate.value);
  const base: Gate = {
    key: said(gate.gate_key), blocking: gate.blocking === true, says: said(gate.rationale),
    state: word === 'passed' || word === 'failed' ? word : word === 'skipped' || word === 'not_applicable' ? 'skipped' : 'waiting',
  };
  if (gate.gate_type === 'approvals' && typeof value.approved === 'number' && typeof value.required === 'number') {
    const by = listOf(gate.reviewers).filter((r) => r.state === 'approved').map((r) => ({ login: said(r.login), you: me !== '' && r.actor_account_id === me }));
    return { ...base, done: value.approved, of: value.required, by };
  }
  if (Array.isArray(value.checks)) {
    const checks = listOf(value.checks);
    return { ...base, done: checks.filter((c) => GOOD.includes(c.conclusion as string)).length, of: checks.length };
  }
  return base;
}

export type Core = Omit<Review, 'owner' | 'repo' | 'repoId' | 'region' | 'beneath' | 'into' | 'findings' | 'memories' | 'made' | 'commits' | 'threads' | 'waiting' | 'upload'>;

// A change with where it lives.
export interface Current {
  repoId: string;
  region: string;
  id: string;
  core: Core;
  beneath: Review['beneath'];
  into: string | null;
}

// The change itself, with its gates. Null when a field is missing without which nothing can be decided.
// `wants`: an approval is all that is missing, and this account may give it.
export function changeOf(answer: unknown, me: string): { id: string; core: Core; wants: boolean } | null {
  const v = fieldsOf(answer);
  const number = numberOf(v.number);
  // A branch without a commit has none, and says so.
  const head = typeof v.head_sha === 'string' && COMMIT.test(v.head_sha) ? v.head_sha : null;
  if (number === null || typeof v.id !== 'string' || !ULID.test(v.id) || (head === null && v.head_sha !== null)) return null;
  const merge = fieldsOf(v.mergeability);
  const gates = listOf(merge.gates).map((g) => gateOf(g, me));
  const conflict = conflictOf(merge.conflict_status);
  const github = said(fieldsOf(merge.forge_merge_block).reason) || null;
  const draft = v.ready_for_review === false;
  const actions = fieldsOf(v.actions);
  const action = (name: string): Fields => fieldsOf(actions[name]);
  const on = (name: string): boolean => action(name).state === 'enabled';
  const open = v.status === 'open' && head !== null;
  const shut = gates.filter((g) => g.blocking && (g.state === 'failed' || g.state === 'waiting'));
  const auto = fieldsOf(v.auto_merge).enabled === true;
  const url = said(v.url);
  const giving = open && on('approve');
  const stop: Review['stop'] = draft ? { why: 'draft' } : conflict === 'conflicting' ? { why: 'conflict' } : shut[0] !== undefined ? { why: 'gate', key: shut[0].key } : github !== null ? { why: 'github' } : null;
  return {
    id: v.id,
    core: {
      number, pr: numberOf(v.gh_pr_id), title: said(v.title), url: url.startsWith('https://entire.com/') ? url : null, branch: said(v.branch) || said(v.original_branch), base: said(v.base), status: said(v.status), head, draft, conflict, github, gates,
      stop,
      may: {
        approve: giving && !auto, withdraw: open && on('withdraw_approval'), merge: open && on('merge') && !auto && stop === null, ready: open && draft && !auto,
        request: open && (giving || (action('approve').state === 'blocked' && action('approve').reason === 'already_approved')), memories: on('edit_memories'),
      },
      past: on('merge_with_bypass'), auto,
    },
    wants: giving && !draft && conflict !== 'conflicting' && shut.length === 1 && shut[0]!.key === 'approvals',
  };
}

function findingOf(c: Fields): Finding[] {
  if (typeof c.id !== 'string' || !ULID.test(c.id) || typeof c.review_id !== 'string' || !ULID.test(c.review_id)) return [];
  const place = fieldsOf(c.location);
  return [{
    id: c.id, review: c.review_id, text: said(c.body, 4000), severity: said(c.severity), file: said(place.file_path) || null, line: numberOf(place.start_line),
    status: said(c.status), reason: said(c.status_reason) || null, by: said(c.actor_display_name),
  }];
}

const part = <T>(answer: Answer<unknown>, read: (value: unknown) => T[]): Part<T> => (answer.ok ? { list: read(answer.value) } : { trouble: answer.text });

export class EntirePage {
  private readonly kept = new Map<string, Kept>();
  // By owner/name in small letters.
  private readonly where = new Map<string, { id: string; region: string }>();
  private readonly stopper = new AbortController();
  readonly set: EntireOptions & { signal: AbortSignal };
  readonly brain: Brain;
  // The reviews a decision is under way on.
  readonly deciding = new Set<string>();

  constructor(private readonly o: EntirePageOptions) {
    const { request: _request, changed: _changed, home: _home, brainMs = 5000, batchMs = 300, ...set } = o;
    this.set = { ...set, signal: this.stopper.signal };
    this.brain = new Brain({ set: this.set, limitMs: brainMs, batchMs, repos: (again) => this.repos(again), projects: () => this.projects() });
  }

  // Ends what is being asked.
  stop(): void {
    this.brain.stop();
    this.stopper.abort();
  }

  // The last answer at once. It is asked for again when it is as old as `fresh`, or now with `again`; one try at a time.
  private look<T>(name: string, load: Load<T>, again: boolean, fresh = FRESH_MS): Asked<T> {
    const kept = this.kept.get(name) ?? { value: null, at: null, tried: -Infinity, fresh, asking: false };
    // Last looked at, last to go.
    this.kept.delete(name);
    this.kept.set(name, kept);
    const now = Date.now();
    // Not one that still counts: a page with more than KEPT open reads them all with each answer, and would never end.
    for (const [old, k] of this.kept) if (this.kept.size > KEPT && !k.asking && old !== name && now - k.tried >= k.fresh) this.kept.delete(old);
    // Every search has a name of its own, and one part.
    const part = name.startsWith('memories ') ? 'memories' : name;
    if (!kept.asking && (again || now - kept.tried >= fresh)) {
      kept.asking = true;
      kept.tried = now;
      const put = (value: T): void => {
        Object.assign(kept, { value, at: Date.now() });
        this.o.changed(part);
      };
      const run = (): void => void load(put).then(done, (error: unknown) => done(failed('unknown', (error as Error).message)));
      const done = (answer: Answer<T>): void => {
        if (kept.dated) {
          delete kept.dated;
          return run();
        }
        kept.asking = false;
        // From the end: the page reads again now, and what took longer than it counts would be due already.
        kept.tried = Date.now();
        if (answer.ok) delete kept.trouble;
        else kept.trouble = troubleOf(answer);
        if (answer.ok) put(answer.value);
        else this.o.changed(part);
      };
      run();
    }
    return { value: kept.value as T | null, at: kept.at, asking: kept.asking, ...(kept.trouble === undefined ? {} : { trouble: kept.trouble }) };
  }

  // Asked once and kept for an hour; what failed is asked again the next time.
  private readonly hourly = new Map<string, { at: number; answer: Promise<unknown> }>();
  private once<T>(name: string, again: boolean, load: () => Promise<T>, good: (value: T) => boolean): Promise<T> {
    const have = this.hourly.get(name);
    if (have !== undefined && Date.now() - have.at < (again ? FRESH_MS : HOUR_MS)) return have.answer as Promise<T>;
    const answer = load();
    this.hourly.set(name, { at: Date.now(), answer });
    const drop = (): void => void this.hourly.delete(name);
    answer.then((value) => { if (!good(value)) drop(); }, drop);
    return answer;
  }

  projects(again = false): Promise<Answer<Project[]>> {
    return this.once('projects', again, async (): Promise<Answer<Project[]>> => {
      const got = await tell(['project', 'list', '--json'], this.set);
      if (!got.ok) return got;
      if (!Array.isArray(got.value)) return failed('unknown', 'no list of projects');
      return { ok: true, value: listOf(got.value).flatMap((p) => {
        const owner = said(fieldsOf(p.reference).project) || said(p.name);
        return typeof p.id === 'string' && ULID.test(p.id) && OWNER_REPO.test(owner + '/x') ? [{ id: p.id, owner, region: said(p.region) }] : [];
      }) };
    }, (a) => a.ok);
  }

  // The account of the login; empty when Entire does not say.
  account(): Promise<string> {
    return this.once('account', false, async () => {
      const got = await tell(['auth', 'status', '--json'], this.set);
      return got.ok ? said(fieldsOf(got.value).account_id) : '';
    }, (id) => id !== '');
  }

  // The checkouts on this computer in which sessions worked.
  repos(again = false): Promise<Repo[]> {
    return this.once('repos', again, async () => {
      const status = await this.murmur<StatusResult>({ type: 'status' });
      const found = new Map<string, Repo>();
      await pooled(foldersOf(status?.peers ?? []), async (folder) => {
        for (const repo of await findRepos(folder, this.set)) found.set(repo.shared, repo);
      });
      return [...found.values()];
    }, (list) => list.length > 0);
  }

  // Null when the broker is away or older than the question: the rest of the page stands without it.
  murmur<T>(msg: object): Promise<T | null> {
    return this.o.request<T>(msg).catch(() => null);
  }

  async commits(owner: string, repo: string, branch: string): Promise<CommitInfo[]> {
    // Without a branch the broker, as Entire, answers for the whole repository.
    if (branch === '') return [];
    return (await this.murmur<CommitsResult>({ type: 'commits', action: 'list', repo: owner + '/' + repo, branch }))?.commits ?? [];
  }

  // Whether an approval is all a review waits for, with the time the list had for it then.
  private readonly looked = new Map<string, Look>();

  // `groups`: those somebody has open. Only what moves and these are looked at one by one, and when the owner asks `again`
  // what the page says waits for an approval. `decided`: it is only read again after a decision made here.
  reviews(again = false, groups: Array<ReviewRow['group']> = [], decided = false): Asked<Reviews> {
    const list = this.look<Reviews>('reviews', async (put) => {
      const [projects, me] = await Promise.all([this.projects(again), this.account()]);
      if (!projects.ok) return projects;
      const rows: ReviewRow[] = [];
      const wrong: Array<{ project: string; answer: Failed }> = [];
      await pooled(projects.value, async (project) => {
        const got = await this.open(project);
        if (got.ok) rows.push(...got.value.flatMap((trail) => this.rowsOf(trail, project, me)));
        else wrong.push({ project: project.owner, answer: got });
      });
      if (wrong.length > 0 && wrong.length === projects.value.length) return wrong[0]!.answer;
      rows.sort((a, b) => b.at - a.at);
      const answer = { rows, failed: wrong.map(({ project, answer: { text } }) => ({ project, text })) };
      const before = new Map(((this.kept.get('reviews')?.value as Reviews | null | undefined)?.rows ?? []).map((r) => [keyOf(r), r.sessions]));
      // Until the broker has answered again: a row that is on top for its session stays there.
      for (const row of rows) row.sessions = before.get(keyOf(row)) ?? [];
      // One that moves is asked for each time.
      const looks = this.lookInto(rows.filter((r) => r.group === 'progress'), true);
      if (rows.length > 0) put(answer);
      // murmur's own answer does not hold up Entire's.
      const sessions = pooled(rows.filter((r) => r.group !== 'updates'), async (row) => {
        row.sessions = [...new Set((await this.commits(row.owner, row.repo, row.branch)).flatMap((c) => c.sessions))];
      });
      await looks;
      await sessions;
      return { ok: true, value: answer };
    }, again);
    if (list.value === null) return list;
    const { rows } = list.value;
    for (const group of ['quiet', 'updates'] as const) {
      const all = rows.filter((r) => r.group === group);
      if (groups.includes(group)) void this.lookInto(all, again);
      else if (again && !decided) void this.lookInto(all.filter((r) => this.looked.get(keyOf(r))?.approval === true), true);
    }
    const now = Date.now();
    // What a shut group was found to be counts for an hour: nobody looks at it again.
    const looks = rows.map((row) => {
      const look = this.looked.get(keyOf(row));
      const counts = look?.at === row.at && (row.group === 'progress' || groups.includes(row.group) || now - look.tried < HOUR_MS);
      return { row, look, approval: counts ? look.approval : null };
    });
    return {
      ...list, asking: list.asking || looks.some(({ row, look }) => look?.asking === true && (groups.includes(row.group) || look.approval === true)),
      value: { ...list.value, rows: looks.map(({ row, approval }) => ({ ...row, approval })) },
    };
  }

  // Only the change itself says what is still missing. `every`: also those whose last answer still counts.
  private async lookInto(rows: ReviewRow[], every: boolean): Promise<void> {
    const now = Date.now();
    const due = rows.slice(0, this.o.lookMax ?? LOOKED).flatMap((row) => {
      const have = this.looked.get(keyOf(row));
      const same = have?.at === row.at;
      if (same && (have.asking || (!every && now - have.tried < (have.approval === null ? FRESH_MS : HOUR_MS)))) return [];
      // A decision takes the entry out: what was asked before it then goes nowhere.
      const look: Look = { at: row.at, tried: now, approval: same ? have.approval : null, asking: true };
      this.looked.set(keyOf(row), look);
      return [{ row, look }];
    });
    if (due.length === 0) return;
    await pooled(due, async ({ row: { owner, repo, number }, look }) => {
      const [where, me] = await Promise.all([this.hosted(owner, repo), this.account()]);
      const change = where.ok ? await this.change(owner, repo, number, where.value.region) : where;
      look.approval = (change.ok ? changeOf(change.value, me)?.wants : null) ?? null;
      look.asking = false;
    }, LOOKS_AT_ONCE);
    // From the end here too: one that failed early in a slow round would be due already.
    for (const { look } of due) look.tried = Date.now();
    this.o.changed('reviews');
  }

  private async open(project: Project): Promise<Answer<Fields[]>> {
    const items: Fields[] = [];
    let token = '';
    for (let page = 0; page < PAGES; page += 1) {
      const query = new URLSearchParams({ projectId: project.id, status: 'open', phase: 'building', pageSize: '100', ...(token === '' ? {} : { pageToken: token }) });
      const got = await ask('/api/v1/trails?' + String(query), { region: project.region }, this.set);
      if (!got.ok) return got;
      const { items: more, nextPageToken } = fieldsOf(got.value);
      if (!Array.isArray(more)) return failed('unknown', 'no list of reviews');
      items.push(...listOf(more));
      if (typeof nextPageToken !== 'string' || nextPageToken === '') break;
      token = nextPageToken;
    }
    return { ok: true, value: items };
  }

  private rowsOf(trail: Fields, { owner, region }: Project, me: string): ReviewRow[] {
    return listOf(trail.changes).flatMap((c) => {
      const number = numberOf(c.number);
      const repo = said(c.repository);
      if (c.status !== 'open' || number === null || !OWNER_REPO.test(owner + '/' + repo)) return [];
      if (typeof c.repositoryId === 'string' && ULID.test(c.repositoryId)) this.where.set((owner + '/' + repo).toLowerCase(), { id: c.repositoryId, region });
      const branch = said(c.branch);
      const at = timeOf(c.lastActivityAt) ?? timeOf(c.updatedAt) ?? 0;
      const author = said(fieldsOf(trail.author).login);
      const group = UPDATES.test(branch) ? 'updates' : Date.now() - at < QUIET_MS ? 'progress' : 'quiet';
      return [{
        owner, repo, number, pr: numberOf(c.ghPrId), title: said(c.title), branch, code: c.hasCodeChanges === true, readiness: readinessOf(c.readiness),
        conflict: conflictOf(fieldsOf(c.mergeability).conflict_status), at, author: author === '' || trail.authorAccountId === me ? null : author,
        group, approval: null, sessions: [],
      }];
    });
  }

  // After a decision: what was asked before it no longer counts.
  renew(owner: string, repo: string, number: number, list: boolean): void {
    const again = <T>(name: string, look: () => Asked<T>): void => {
      const kept = this.kept.get(name);
      if (kept?.asking) kept.dated = true;
      if (kept !== undefined) look();
    };
    again(['review', owner, repo, String(number)].join('/'), () => this.review(owner, repo, number, true));
    if (list) {
      this.looked.delete(keyOf({ owner, repo, number }));
      again('reviews', () => this.reviews(true, [], true));
    }
  }

  private change(owner: string, repo: string, number: number, region: string): Promise<Answer<unknown>> {
    return ask('/api/v1/trails/gh/' + owner + '/' + repo + '/' + String(number), { region }, this.set);
  }

  // Those whose memories can be opened. Neither Brain nor Entire is asked about a memory for it.
  repositories(again = false): Asked<Repositories> {
    return this.look<Repositories>('repositories', async () => ({ ok: true, value: await this.brain.repositories(again) }), again);
  }

  // The newest ones of a repository for an empty question.
  memories(query: MemoryQuery, again = false): Asked<Memories> {
    const q = query.q.trim();
    const { repo, all = false } = query;
    const kind = /^[a-z]+(?:[_-][a-z]+)*$/.test(query.kind ?? '') ? query.kind : undefined;
    const asked: MemoryQuery = { q, all, ...(repo === undefined || repo === '' ? {} : { repo }), ...(kind === undefined ? {} : { kind }) };
    const name = 'memories ' + JSON.stringify([q, asked.repo, kind, all]);
    // Half a list of the newest is for a page that has none.
    const half = (put: (value: Memories) => void) => (value: Memories): void => { if (q !== '' || this.kept.get(name)?.value == null) put(value); };
    return this.look<Memories>(name, (put) => this.brain.search(name, asked, again, half(put)), this.brain.resume(name) || again, q === '' ? NEWEST_MS : FRESH_MS);
  }

  memory(id: string, repo: string, again = false): Asked<Opened> {
    return this.look<Opened>(['memory', repo, id].join('/'), async () => {
      const got = await this.brain.chain(id, repo);
      if (!got.ok) return got;
      const { commit, session } = got.value.memory;
      const [handles, found] = await Promise.all([
        session === null ? {} as Record<string, string> : this.handles([session]),
        commit === null ? null : this.murmur<CommitsResult>({ type: 'commits', action: 'list', hash: commit }),
      ]);
      const made = found?.commits.find((c) => c.sha === commit && c.repo.toLowerCase() === repo.toLowerCase());
      const rows = (this.kept.get('reviews')?.value as Reviews | null | undefined)?.rows ?? [];
      const row = made === undefined ? undefined : rows.find((r) => (r.owner + '/' + r.repo).toLowerCase() === repo.toLowerCase() && r.branch === made.branch);
      return { ok: true, value: {
        ...got.value, title: made?.title ?? null, handle: session === null ? null : handles[session] ?? null,
        review: row === undefined ? null : { owner: row.owner, repo: row.repo, number: row.number, pr: row.pr, title: row.title },
      } };
    }, again);
  }

  // What a decision made of a memory, in every answer that shows it: this computer's copy follows only at Brain's next sync.
  settle(repo: string, id: string, where: Where, change: Partial<Memory>, next?: Memory): void {
    this.brain.settle(repo, id, where, change, next);
    const put = (list: Memory[]): Memory[] => list.flatMap((m) => {
      if (m.id !== id || m.repo.toLowerCase() !== repo.toLowerCase()) return [m];
      return [...(next === undefined || list.some((l) => l.id === next.id) ? [] : [this.brain.get(repo, next.id)!]), this.brain.get(repo, id)!];
    });
    for (const [name, kept] of this.kept) {
      const [kind] = name.split(/[ /]/, 1);
      if (kind !== 'memories' && kind !== 'memory' && kind !== 'review') continue;
      // What is being asked was asked before it.
      if (kept.asking) kept.dated = true;
      if (kind === 'memory') kept.tried = -Infinity;
      if (kept.value === null) continue;
      if (kind === 'memories') kept.value = { ...(kept.value as Memories), rows: put((kept.value as Memories).rows) };
      const { memories } = kept.value as Partial<Review>;
      if (kind === 'review' && 'list' in memories!) kept.value = { ...(kept.value as Review), memories: { list: put(memories.list) } };
      this.o.changed(kind === 'memories' ? kind : name);
    }
  }

  agents(again = false): Asked<Agents> {
    return this.look<Agents>('agents', async (put) => {
      // Parts are for a page that has nothing: what is there stays until all of it is new.
      const first = this.kept.get('agents')!.value === null;
      return agentsOf({
        set: this.set, home: this.o.home ?? getPaths(this.set.env?.MURMUR_HOME).home, checkouts: await this.repos(again),
        outgoing: (repo) => this.outgoing(repo), handles: (ids) => this.handles(ids),
      }, (value) => { if (first) put(value); });
    }, again);
  }

  // The id of a repository and the region it lives in: neither is in the answer about a change.
  private async hosted(owner: string, repo: string): Promise<Answer<{ id: string; region: string }>> {
    const key = (owner + '/' + repo).toLowerCase();
    const known = this.where.get(key);
    if (known !== undefined) return { ok: true, value: known };
    const [got, projects] = await Promise.all([tell(['repo', 'view', 'gh/' + owner + '/' + repo, '--json'], this.set), this.projects()]);
    if (!got.ok) return got;
    if (!projects.ok) return projects;
    const { repoId } = fieldsOf(got.value);
    const project = projects.value.find((p) => p.owner.toLowerCase() === owner.toLowerCase());
    if (typeof repoId !== 'string' || !ULID.test(repoId) || project === undefined) return failed('unknown', 'Entire does not say where ' + owner + '/' + repo + ' is');
    const found = { id: repoId, region: project.region };
    this.where.set(key, found);
    return { ok: true, value: found };
  }

  // The change alone, as Entire has it at this moment, and with `stack` those a merge takes along.
  async current(owner: string, repo: string, number: number, stack: boolean): Promise<Answer<Current>> {
    const [where, me] = await Promise.all([this.hosted(owner, repo), this.account()]);
    if (!where.ok) return where;
    const { id: repoId, region } = where.value;
    const [got, answer] = await Promise.all([this.change(owner, repo, number, region), stack ? this.stack(repoId, region, number) : null]);
    if (!got.ok) return got;
    const change = changeOf(got.value, me);
    return change === null ? failed('unknown', 'a review without its number, id or commit') : { ok: true, value: { repoId, region, ...change, ...takenAlong(answer, change.core.base) } };
  }

  private stack(repoId: string, region: string, number: number): Promise<Answer<unknown>> {
    return ask('/api/v1/repos/' + repoId + '/changes/' + String(number) + '/stack', { region }, this.set);
  }

  review(owner: string, repo: string, number: number, again = false): Asked<Review> {
    return this.look<Review>(['review', owner, repo, String(number)].join('/'), async () => {
      const now = await this.current(owner, repo, number, false);
      if (!now.ok) return now;
      const { id, core, repoId, region } = now.value;
      const full = owner + '/' + repo;
      const at = '/api/v1/repos/' + repoId;
      const query = (path: string): Promise<Answer<unknown>> => ask(path, { region }, this.set);
      const [stack, findings, memories, sessions, commits, outgoing] = await Promise.all([
        this.stack(repoId, region, number),
        query(at + '/changes/' + String(number) + '/reviews/comments?include_dismissed=true'),
        query('/api/v1/brain/repos/' + repoId + '/memories?trail=' + id),
        core.branch === '' ? { ok: true as const, value: {} } : query(at + '/sessions?' + String(new URLSearchParams({ branch: core.branch, limit: '20' }))),
        this.commits(owner, repo, core.branch),
        this.outgoing(full),
      ]);
      const along = takenAlong(stack, core.base);
      const remembered = part(memories, (v) => onlineMemories(v, full));
      if ('list' in remembered) remembered.list = this.brain.learn(remembered.list, { repo: full, id: repoId, region });
      const threads = new Map(commits.flatMap((c) => c.threads.filter((t) => t.named).map((t) => [t.threadId, t.label])));
      return { ok: true, value: {
        owner, repo, repoId, region, ...core, may: { ...core.may, merge: core.may.merge && along.into !== null }, ...along,
        findings: part(findings, (v) => listOf(fieldsOf(v).comments).flatMap(findingOf)),
        memories: remembered,
        made: await this.makers(sessions, commits),
        commits: commits.length,
        threads: [...threads].map(([threadId, label]) => ({ threadId, label })),
        waiting: outgoing === null ? null : commits.filter((c) => c.checkpoint !== null && outgoing.ids.has(c.checkpoint)).length,
        upload: outgoing?.upload ?? null,
      } };
    }, again);
  }

  // Both know a session by the id its own CLI gave it.
  private async makers(answer: Answer<unknown>, commits: CommitInfo[]): Promise<Part<Maker>> {
    const made = new Map<string, Maker>();
    for (const handle of commits.flatMap((c) => c.sessions)) made.set(handle, { handle, name: handle, commits: (made.get(handle)?.commits ?? 0) + 1 });
    if (!answer.ok) return made.size > 0 ? { list: [...made.values()] } : { trouble: answer.text };
    const sessions = listOf(fieldsOf(answer.value).sessions).filter((s) => typeof s.sessionId === 'string');
    const handles = await this.handles(sessions.map((s) => s.sessionId as string));
    for (const s of sessions) {
      const handle = handles[s.sessionId as string];
      if (handle === undefined) made.set('id ' + (s.sessionId as string), { handle: null, name: said(s.customName) || said(s.displayName) || said(s.agent), commits: numberOf(s.checkpointCount) ?? 0 });
      else if (!made.has(handle)) made.set(handle, { handle, name: handle, commits: numberOf(s.checkpointCount) ?? 0 });
    }
    return { list: [...made.values()] };
  }

  // By the CLI's own session id, the handle murmur knows it under.
  async handles(ids: string[]): Promise<Record<string, string>> {
    return (await this.murmur<{ handles: Record<string, string> }>({ type: 'commits', action: 'sessions', ids }))?.handles ?? {};
  }

  // Null when no checkout of the repository is known here, or it cannot say.
  private async outgoing(full: string): Promise<Outgoing | null> {
    const checkout = (await this.repos()).find((r) => r.name.toLowerCase() === full.toLowerCase());
    if (checkout === undefined) return null;
    const got = await tell(['checkpoint', 'list', '--outgoing', '--json'], { ...this.set, cwd: checkout.dir });
    const { checkpoints, checkpoint_push_disabled: off, checkpoint_push_policy: policy, checkpoint_push_policy_error: unread } = fieldsOf(got.ok ? got.value : null);
    if (!Array.isArray(checkpoints)) return null;
    // While Entire cannot read the policy, a git push sends nothing either.
    const manual = policy === 'manual' || said(unread) !== '';
    return { ids: new Set(listOf(checkpoints).map((c) => said(c.checkpoint_id))), upload: off === true ? 'off' : manual ? 'manual' : 'automatic' };
  }
}

// What a merge takes along and where it lands. Not known: no Merge, so that no window leaves something out.
export function takenAlong(answer: Answer<unknown> | null, base: string): Pick<Review, 'beneath' | 'into'> {
  const unknown = { beneath: null, into: null };
  if (answer === null || !answer.ok) return unknown;
  const { stack, unavailable } = fieldsOf(answer.value);
  if (unavailable === true || stack === undefined) return unknown;
  if (stack === null) return { beneath: [], into: base };
  const { position, pull_requests: all, base: bottom } = fieldsOf(stack);
  const at = numberOf(position);
  if (at === null || !Array.isArray(all) || at > all.length) return unknown;
  if (at === 1) return { beneath: [], into: base };
  const beneath: NonNullable<Review['beneath']> = [];
  for (const p of listOf(all).slice(0, at - 1)) {
    const number = numberOf(p.trail_number);
    const status = said(p.status).toLowerCase();
    if (status === 'merged') continue;
    // Entire merges it only when each one beneath is open.
    if (number === null || status !== 'open') return unknown;
    beneath.push({ number, pr: numberOf(p.pr_number), title: said(p.title) });
  }
  const into = said(bottom);
  // With all beneath merged already, it is only sure where both name the same branch.
  return into === '' || (beneath.length === 0 && into !== base) ? unknown : { beneath, into };
}
