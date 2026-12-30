// What the Entire page shows: the open reviews, the memories and how the agents use both. Entire is asked only while somebody looks.

import { COMMIT, OWNER_REPO, ULID, ask, failed, fieldsOf, listOf, numberOf, said, tell, timeOf } from './entire-api.js';
import type { Answer, EntireOptions, Failed, Fields } from './entire-api.js';
import { foldersOf } from './entire-choose.js';
import { agentsOf } from './entire-agents.js';
import type { Agents } from './entire-agents.js';
import { getPaths } from './config.js';
import { Brain, onlineMemories } from './entire-memories.js';
import type { Chain, Memories, Memory, MemoryQuery } from './entire-memories.js';
import type { CommitInfo, CommitsResult, StatusResult } from './protocol.js';
import { findRepos, pooled } from './work.js';
import type { Repo } from './work.js';

const FRESH_MS = 60_000;
const HOUR_MS = 3_600_000;
const QUIET_MS = 14 * 86_400_000;
const KEPT = 40;
const PAGES = 10;
// shortcut: the newest of those in progress are looked at one by one; more when somebody has more in one fortnight.
const LOOKED = 24;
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
  // Nothing but an approval is missing.
  approval: boolean;
  // Of murmur, that made its commits; only for those in progress.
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

export interface Review {
  owner: string;
  repo: string;
  // What Entire's service knows the repository by, and where it lives.
  repoId: string;
  region: string;
  number: number;
  pr: number | null;
  title: string;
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
  may: { approve: boolean; withdraw: boolean; request: boolean; ready: boolean; merge: boolean; memories: boolean };
  // Merging past a gate is only linked.
  past: boolean;
  // Merged with it, the lowest first. Null when Entire did not say.
  beneath: Array<{ number: number | null; pr: number | null; title: string }> | null;
  findings: Part<Finding>;
  memories: Part<Memory>;
  made: Part<Maker>;
  commits: number;
  threads: Array<{ threadId: number; label: string }>;
  // Checkpoints of its commits that wait on this computer for the next push; null without a checkout here.
  waiting: number | null;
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

interface Kept {
  value: unknown;
  at: number | null;
  tried: number;
  asking: boolean;
  trouble?: Pick<Failed, 'why' | 'text'>;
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

type Core = Omit<Review, 'owner' | 'repo' | 'repoId' | 'region' | 'beneath' | 'findings' | 'memories' | 'made' | 'commits' | 'threads' | 'waiting'>;

// The change itself, with its gates. Null when a field is missing without which nothing can be decided.
export function changeOf(answer: unknown, me: string): { id: string; core: Core } | null {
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
  const gate = gates.find((g) => g.blocking && (g.state === 'failed' || g.state === 'waiting'));
  return {
    id: v.id,
    core: {
      number, pr: numberOf(v.gh_pr_id), title: said(v.title), branch: said(v.branch), base: said(v.base), status: said(v.status), head, draft, conflict, github, gates,
      stop: draft ? { why: 'draft' } : conflict === 'conflicting' ? { why: 'conflict' } : gate !== undefined ? { why: 'gate', key: gate.key } : github !== null ? { why: 'github' } : null,
      may: {
        approve: open && on('approve'), withdraw: open && on('withdraw_approval'), merge: open && on('merge'), ready: open && draft,
        request: open && (on('approve') || (action('approve').state === 'blocked' && action('approve').reason === 'already_approved')), memories: on('edit_memories'),
      },
      past: on('merge_with_bypass'),
    },
  };
}

// Whether an approval is all that is missing, and this account may give it.
const wantsApproval = ({ may, draft, conflict, gates }: Core): boolean => {
  const open = gates.filter((g) => g.blocking && (g.state === 'failed' || g.state === 'waiting'));
  return may.approve && !draft && conflict !== 'conflicting' && open.length === 1 && open[0]!.key === 'approvals';
};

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
  private readonly set: EntireOptions & { signal: AbortSignal };
  private readonly brain: Brain;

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

  // The last answer at once. It is asked for again when it is a minute old, or now with `again`; one try at a time.
  private look<T>(name: string, load: Load<T>, again: boolean): Asked<T> {
    const kept = this.kept.get(name) ?? { value: null, at: null, tried: -Infinity, asking: false };
    // Last looked at, last to go.
    this.kept.delete(name);
    this.kept.set(name, kept);
    for (const [old, { asking }] of this.kept) if (this.kept.size > KEPT && !asking && old !== name) this.kept.delete(old);
    const now = Date.now();
    // Every search has a name of its own, and one part.
    const part = name.startsWith('memories ') ? 'memories' : name;
    if (!kept.asking && (again || now - kept.tried >= FRESH_MS)) {
      kept.asking = true;
      kept.tried = now;
      const put = (value: T): void => {
        Object.assign(kept, { value, at: Date.now() });
        this.o.changed(part);
      };
      const done = (answer: Answer<T>): void => {
        kept.asking = false;
        if (answer.ok) delete kept.trouble;
        else kept.trouble = troubleOf(answer);
        if (answer.ok) put(answer.value);
        else this.o.changed(part);
      };
      load(put).then(done, (error: unknown) => done(failed('unknown', (error as Error).message)));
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
  private murmur<T>(msg: object): Promise<T | null> {
    return this.o.request<T>(msg).catch(() => null);
  }

  private async commits(owner: string, repo: string, branch: string): Promise<CommitInfo[]> {
    return (await this.murmur<CommitsResult>({ type: 'commits', action: 'list', repo: owner + '/' + repo, branch }))?.commits ?? [];
  }

  reviews(again = false): Asked<Reviews> {
    return this.look<Reviews>('reviews', async (put) => {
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
      const progress = rows.filter((r) => r.group === 'progress').slice(0, LOOKED);
      if (progress.length > 0) put(answer);
      // Only the change itself says what is still missing.
      await pooled(progress, async (row) => {
        const region = projects.value.find((p) => p.owner === row.owner)!.region;
        const [change, commits] = await Promise.all([this.change(row.owner, row.repo, row.number, region), this.commits(row.owner, row.repo, row.branch)]);
        const read = change.ok ? changeOf(change.value, me) : null;
        row.approval = read !== null && wantsApproval(read.core);
        row.sessions = [...new Set(commits.flatMap((c) => c.sessions))];
      });
      return { ok: true, value: answer };
    }, again);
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
      return [{
        owner, repo, number, pr: numberOf(c.ghPrId), title: said(c.title), branch, code: c.hasCodeChanges === true, readiness: readinessOf(c.readiness),
        conflict: conflictOf(fieldsOf(c.mergeability).conflict_status), at, author: author === '' || trail.authorAccountId === me ? null : author,
        group: UPDATES.test(branch) ? 'updates' : Date.now() - at < QUIET_MS ? 'progress' : 'quiet', approval: false, sessions: [],
      }];
    });
  }

  private change(owner: string, repo: string, number: number, region: string): Promise<Answer<unknown>> {
    return ask('/api/v1/trails/gh/' + owner + '/' + repo + '/' + String(number), { region }, this.set);
  }

  // Null value for an empty question, which asks nothing.
  memories(query: MemoryQuery, again = false): Asked<Memories> {
    const q = query.q.trim();
    if (q === '') return { value: null, at: null, asking: false };
    const { repo, all = false } = query;
    const kind = /^[a-z]+(?:[_-][a-z]+)*$/.test(query.kind ?? '') ? query.kind : undefined;
    const asked: MemoryQuery = { q, all, ...(repo === undefined || repo === '' ? {} : { repo }), ...(kind === undefined ? {} : { kind }) };
    const name = 'memories ' + JSON.stringify([q, asked.repo, kind, all]);
    return this.look<Memories>(name, (put) => this.brain.search(name, asked, again, put), this.brain.resume(name) || again);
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

  agents(again = false): Asked<Agents> {
    return this.look<Agents>('agents', async (put) => agentsOf({
      set: this.set, home: this.o.home ?? getPaths(this.set.env?.MURMUR_HOME).home, checkouts: await this.repos(again),
      outgoing: (repo) => this.outgoing(repo), handles: (ids) => this.handles(ids),
    }, put), again);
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

  review(owner: string, repo: string, number: number, again = false): Asked<Review> {
    return this.look<Review>(['review', owner, repo, String(number)].join('/'), async () => {
      const [where, me] = await Promise.all([this.hosted(owner, repo), this.account()]);
      if (!where.ok) return where;
      const { id: repoId, region } = where.value;
      const got = await this.change(owner, repo, number, region);
      if (!got.ok) return got;
      const change = changeOf(got.value, me);
      if (change === null) return failed('unknown', 'a review without its number, id or commit');
      const { id, core } = change;
      const full = owner + '/' + repo;
      const at = '/api/v1/repos/' + repoId;
      const query = (path: string): Promise<Answer<unknown>> => ask(path, { region }, this.set);
      const [stack, findings, memories, sessions, commits, waiting] = await Promise.all([
        query(at + '/changes/' + String(number) + '/stack'),
        query(at + '/changes/' + String(number) + '/reviews/comments?include_dismissed=true'),
        query('/api/v1/brain/repos/' + repoId + '/memories?trail=' + id),
        query(at + '/sessions?' + String(new URLSearchParams({ branch: core.branch, limit: '20' }))),
        this.commits(owner, repo, core.branch),
        this.outgoing(full),
      ]);
      const beneath = beneathOf(stack);
      const threads = new Map(commits.flatMap((c) => c.threads.filter((t) => t.named).map((t) => [t.threadId, t.label])));
      return { ok: true, value: {
        owner, repo, repoId, region, ...core, may: { ...core.may, merge: core.may.merge && beneath !== null }, beneath,
        findings: part(findings, (v) => listOf(fieldsOf(v).comments).flatMap(findingOf)),
        memories: part(memories, (v) => onlineMemories(v, full)),
        made: await this.makers(sessions, commits),
        commits: commits.length,
        threads: [...threads].map(([threadId, label]) => ({ threadId, label })),
        waiting: waiting === null ? null : commits.filter((c) => c.checkpoint !== null && waiting.has(c.checkpoint)).length,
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

  // The checkpoints the next push of a checkout sends; null when none of the repository is known here, or it cannot say.
  private async outgoing(full: string): Promise<Set<string> | null> {
    const checkout = (await this.repos()).find((r) => r.name.toLowerCase() === full.toLowerCase());
    if (checkout === undefined) return null;
    const got = await tell(['checkpoint', 'list', '--outgoing', '--json'], { ...this.set, cwd: checkout.dir });
    const list = got.ok ? fieldsOf(got.value).checkpoints : undefined;
    return Array.isArray(list) ? new Set(listOf(list).map((c) => said(c.checkpoint_id))) : null;
  }
}

// Those a merge takes along. Null when it is not known, so that no window leaves one out.
function beneathOf(answer: Answer<unknown>): Review['beneath'] {
  if (!answer.ok) return null;
  const { stack, unavailable } = fieldsOf(answer.value);
  if (unavailable === true || stack === undefined) return null;
  if (stack === null) return [];
  const { position, pull_requests: all } = fieldsOf(stack);
  const at = numberOf(position);
  if (at === null || !Array.isArray(all) || at > all.length) return null;
  return listOf(all).slice(0, at - 1).map((p) => ({ number: numberOf(p.trail_number), pr: numberOf(p.pr_number), title: said(p.title) }));
}
