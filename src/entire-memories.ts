// The memories of Entire Brain: on this computer through its command, online through Entire's service.

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { COMMIT, FACT, OWNER_REPO, REGION, ULID, ask, failed, fieldsOf, listOf, said, tell, timeOf } from './entire-api.js';
import type { Answer, EntireOptions, Failed, Fields } from './entire-api.js';
import type { Project } from './entire-view.js';
import { readObject } from './jsonfile.js';
import { findTool, runTool } from './models.js';
import { git, pooled } from './work.js';
import type { Repo } from './work.js';

const AGAIN = 'search for this memory again';
const NOWHERE = 'it is not known in which region of Entire its memories are';
// So many of its own words find a memory, and so far down the replaced ones are looked for.
const Q_MAX = 300;
const WIDE = ['--k', '20', '--all'];
// What `remember` takes; any other it works out from the text.
export const KINDS = ['decision', 'invariant', 'gotcha', 'preference', 'convention'];
// What Brain writes when it has none is 34 bytes; one memory is some hundred.
const EMPTY_STORE = 64;
// Beside the memories: how often they were asked for, their subjects, and where they go online.
const BESIDE = ['vitality.ndjson', 'taxonomy.json', 'hosted-target.json'];
// Without a search so many of the one repository asked for.
const NEWEST = 50;
// Brain's list names every memory of a repository: 46 MB in 1.6 s for 28,000.
const LIST_BYTES = 256 * 1024 * 1024;
const LIST_TIMES = 4;
const PATH = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){2}$/;
// Longer than any memory seen; the service takes 16 KB for a new text.
const TEXT_MAX = 16 * 1024;

export interface Memory {
  id: string;
  // owner/name.
  repo: string;
  text: string;
  // gotcha, invariant, decision and others: Entire adds to them.
  kind: string;
  at: number | null;
  status: 'active' | 'superseded' | 'retracted';
  // The memory that took its place.
  next: string | null;
  // Somebody looked at it and kept it.
  kept: boolean;
  here: boolean;
  online: boolean;
  // Active on this computer, although Entire says replaced or retracted.
  stillHere: boolean;
  // Its new text is written here by a Replace, and it is still active here.
  rewritten: boolean;
  commit: string | null;
  session: string | null;
}

export const statusOf = (v: unknown): Memory['status'] => (v === 'superseded' || v === 'retracted' ? v : 'active');

// A memory as the service gives it; nothing without an id that is one.
export function onlineMemory(item: Fields, repo: string): Memory[] {
  if (typeof item.factId !== 'string' || !FACT.test(item.factId)) return [];
  const from = listOf(item.provenance).map(({ commit, sessionId }) => ({ commit: said(commit), session: said(sessionId) }));
  return [{
    id: item.factId, repo, text: said(item.text, TEXT_MAX), kind: said(item.kind), at: timeOf(item.recordCreatedAt) ?? timeOf(item.createdAt),
    status: statusOf(item.status), next: said(item.supersededBy) || null, kept: item.accepted === true, here: false, online: true, stillHere: false, rewritten: false,
    commit: from.find((f) => f.commit !== '')?.commit ?? null, session: from.find((f) => f.session !== '')?.session ?? null,
  }];
}

export const onlineMemories = (answer: unknown, repo: string): Memory[] => listOf(fieldsOf(answer).items).flatMap((item) => onlineMemory(item, repo));

// A memory as `entire brain recall` gives it.
export function localMemory(item: Fields, repo: string): Memory[] {
  // A candidate is not yet a memory; Brain lists it only together with the replaced ones.
  if (typeof item.id !== 'string' || !FACT.test(item.id) || item.status === 'candidate') return [];
  const from = listOf(item.provenance);
  return [{
    id: item.id, repo, text: said(item.text, TEXT_MAX), kind: said(item.kind), at: timeOf(item.created_at), status: statusOf(item.status), next: said(item.superseded_by) || null,
    kept: false, here: true, online: false, stillHere: false, rewritten: false, commit: from.map((f) => said(f.commit)).find((c) => COMMIT.test(c)) ?? null, session: from.map((f) => said(f.session_id)).find((v) => v !== '') ?? null,
  }];
}

// One memory of both places. Entire's word counts: this computer follows only at Brain's next sync.
function joined(online: Memory, here: Memory): Memory {
  return {
    ...online, here: true, text: online.text || here.text, at: online.at ?? here.at,
    next: online.next ?? here.next, commit: online.commit ?? here.commit, session: online.session ?? here.session,
  };
}

// Every memory in Brain's list, which files them under their paths.
const inList = (node: Fields): Fields[] => [...listOf(node.facts), ...listOf(node.children).flatMap(inList)];

// One after the other, in the order in which they first come.
function byRepo(rows: Memory[]): Memory[][] {
  const groups = new Map<string, Memory[]>();
  for (const row of rows) {
    const key = row.repo.toLowerCase();
    groups.set(key, [...groups.get(key) ?? [], row]);
  }
  return [...groups.values()];
}

// One checkout stands for a repository, however many there are.
const oneEach = (checkouts: Repo[]): Repo[] => [...new Map(checkouts.map((r) => [r.name.toLowerCase(), r])).values()];

const keyOf = (repo: string, id: string): string => repo.toLowerCase() + ' ' + id;

// What each place said of one memory, never merged: one place says nothing about the other.
type Copies = Partial<Record<Where, Memory>>;

export interface BrainData {
  // False when this computer has no Brain.
  brain: boolean;
  // Where Brain keeps its repositories; null when no checkout here could say.
  data: string | null;
  trouble?: string;
}

// `entire brain path` names the folder of the repository it runs in, and writes nothing.
export async function brainData(checkouts: Repo[], set: EntireOptions): Promise<BrainData> {
  const tool = findTool('entire', set);
  if (tool === null) return { brain: false, data: null };
  let trouble: string | undefined;
  for (const { dir } of [...checkouts].sort((a, b) => Number(b.github ?? false) - Number(a.github ?? false)).slice(0, 3)) {
    try {
      const got = await runTool(tool.file, ['brain', 'path'], { cwd: dir, env: { ...tool.env, ENTIRE_NO_AUTO_UPDATE: '1' }, limitMs: set.limitMs ?? 5000, ...(set.signal === undefined ? {} : { signal: set.signal }) });
      if (got.code !== 0 && /plugin is not installed/i.test(got.err)) return { brain: false, data: null };
      const found = /^(.*[/\\]repos[/\\]gh)[/\\][^/\\\n]+[/\\][^/\\\n]+$/.exec(got.out.trim())?.[1];
      if (got.code === 0 && found !== undefined) return { brain: true, data: found };
      trouble = said(got.err.trim().split('\n')[0]) || 'Brain does not say where its memories are';
    } catch (error) {
      trouble = 'Entire ' + (error as Error).message;
    }
  }
  return { brain: true, data: null, ...(trouble === undefined ? {} : { trouble }) };
}

interface Connected {
  repo: string;
  id: string;
  // As the address of its service names it.
  region: string | undefined;
}

// Brain's folder of a repository has small letters and no dot in front, so two names can share one.
const folderOf = (repo: string): string => repo.toLowerCase().replace('/.', '/');

// Whether Brain's files say that there are no memories of it on this computer: by their sizes, since one can be 46 MB.
// False also where they look different from what is known.
async function noneIn(data: string, repo: string): Promise<boolean> {
  const dir = join(data, folderOf(repo), 'facts');
  const size = (...path: string[]): Promise<number> => stat(join(dir, ...path)).then((s) => s.size, () => Infinity);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT';
  }
  if (names.includes('store.json')) return await size('store.json') <= EMPTY_STORE;
  // Before that file each branch had a folder.
  const sizes = await Promise.all(names.filter((name) => !BESIDE.includes(name)).map((name) => size(name, 'facts.ndjson')));
  return sizes.every((bytes) => bytes === 0);
}

// Brain notes beside each connected repository what Entire knows it by.
async function connectedIn(data: string, checkouts: Repo[]): Promise<Connected[]> {
  const names = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
  const here = new Set(checkouts.map((r) => r.name.toLowerCase()));
  const dotted = new Map(checkouts.filter((r) => r.name.includes('/.') && !here.has(folderOf(r.name))).map((r) => [folderOf(r.name), r.name]));
  const found: Connected[] = [];
  for (const owner of await names(data)) {
    for (const name of await names(join(data, owner))) {
      let hosted: Record<string, unknown> | null = null;
      try {
        hosted = readObject(join(data, owner, name, 'hosted.json'));
      } catch {
        // Not read, then not asked.
      }
      const id = hosted?.repo_id;
      // The owner switched its memories online off: no words of a search go there.
      if (hosted?.opted_out === true || typeof id !== 'string' || !ULID.test(id) || !OWNER_REPO.test(owner + '/' + name)) continue;
      const repo = owner + '/' + name;
      found.push({ repo: dotted.get(repo.toLowerCase()) ?? repo, id, region: /(?:\baws-|\/\/)(us|eu)[.-]/.exec(said(hosted?.base_url))?.[1] });
    }
  }
  return found;
}

export interface MemoryQuery {
  // Empty: the newest ones.
  q: string;
  // owner/name; all of them without it.
  repo?: string;
  kind?: string;
  // Also replaced and retracted ones.
  all?: boolean;
}

export type Where = 'here' | 'online';

export interface Memories {
  q: string;
  // What came first stands first: later answers go below. Without a search the newest first.
  rows: Memory[];
  // repo is '' for what is not about one repository.
  failed: Array<{ repo: string; where: Where; text: string }>;
  // False: Brain is not on this computer.
  brain: boolean;
  // Repositories asked so far.
  asked: { here: number; online: number };
  // Without a search: how many a repository, in small letters, has on this computer.
  counts: Record<string, number>;
  // ENTIRE_BRAIN_NO_EGRESS: nothing is asked online.
  noEgress: boolean;
  // Seen in any search since the dashboard runs.
  kinds: string[];
}

// The repositories whose memories can be opened.
export interface Repositories {
  // Those with a checkout here first, the one with the newest commit on top; then those that are only online, by name.
  rows: Array<{
    // owner/name.
    repo: string;
    here: boolean;
    online: boolean;
    // When the newest commit of its branches here was made; null without one.
    at: number | null;
    // Brain has no memories of it on this computer. False also where that is not known.
    none: boolean;
  }>;
  // False: Brain is not on this computer.
  brain: boolean;
  // ENTIRE_BRAIN_NO_EGRESS: nothing is asked online, so none is only online.
  noEgress: boolean;
  // Why it cannot be said where Brain keeps them.
  failed: Memories['failed'];
  // As in Memories, with those Brain takes for a new one.
  kinds: string[];
}

export interface Chain {
  memory: Memory;
  // What took its place, the nearest first.
  newer: Memory[];
  // What it took the place of, the nearest first.
  older: Memory[];
  // Where it could not be asked for, so that it may be there too.
  unsure: Where[];
  // ENTIRE_BRAIN_NO_EGRESS: no refresh changes what is unsure online.
  noEgress: boolean;
}

export interface BrainOptions {
  // The signal ends with the page.
  set: EntireOptions & { signal: AbortSignal };
  repos(again: boolean): Promise<Repo[]>;
  projects(): Promise<Answer<Project[]>>;
  // What one search in a checkout may take.
  limitMs: number;
  // Answers that come in within this go in together.
  batchMs: number;
}

// The searches of the Entire page, and what they learnt.
export class Brain {
  private running: AbortController | null = null;
  // Searches another one ended.
  private readonly ended = new Set<string>();
  // Whether a connected repository has memories online, by its id.
  private readonly probes = new Map<string, Promise<Answer<boolean>>>();
  private readonly seen = new Map<string, Copies>();
  // The old ones of the new texts written here.
  private readonly rewritten = new Set<string>();
  private readonly kinds = new Set<string>();
  // The connected repositories a search or a review has met, by owner/name in small letters.
  private readonly places = new Map<string, Connected>();
  private found: Promise<BrainData> | null = null;

  constructor(private readonly o: BrainOptions) {}

  stop(): void {
    this.running?.abort();
  }

  // An ended search is asked again when somebody looks while none runs: two pages never end each other in turns.
  resume(name: string): boolean {
    return this.running === null && this.ended.delete(name);
  }

  get noEgress(): boolean {
    return ((this.o.set.env ?? process.env).ENTIRE_BRAIN_NO_EGRESS ?? '') !== '';
  }

  private data(repos: Repo[], again: boolean): Promise<BrainData> {
    if (again || this.found === null) {
      this.found = brainData(repos, { ...this.o.set, limitMs: this.o.limitMs });
      // Kept only once it has found the place.
      void this.found.then((got) => { if (got.data === null) this.found = null; });
    }
    return this.found;
  }

  private file(m: Memory): string {
    const key = keyOf(m.repo, m.id);
    this.seen.set(key, { ...this.seen.get(key), ...(m.here ? { here: { ...m, online: false } } : {}), ...(m.online ? { online: { ...m, here: false } } : {}) });
    return key;
  }

  // One as both places have it.
  get(repo: string, id: string): Memory | undefined {
    const key = keyOf(repo, id);
    const { here, online } = this.seen.get(key) ?? {};
    const one = here !== undefined && online !== undefined ? joined(online, here) : online ?? here;
    const active = here?.status === 'active';
    return one && { ...one, stillHere: active && online !== undefined && online.status !== 'active', rewritten: active && this.rewritten.has(key) };
  }

  // The memories another answer showed: they can be opened and decided on as those a search found.
  learn(memories: Memory[], place: Connected): Memory[] {
    this.places.set(place.repo.toLowerCase(), place);
    return memories.map((m) => {
      this.file(m);
      return this.get(m.repo, m.id)!;
    });
  }

  // What became of one in the place it was decided in.
  settle(repo: string, id: string, where: Where, change: Partial<Memory>, next?: Memory): void {
    const copy = this.seen.get(keyOf(repo, id))?.[where] ?? this.get(repo, id);
    if (copy !== undefined) this.file({ ...copy, here: where === 'here', online: where === 'online', ...change });
    if (next === undefined) return;
    this.file(next);
    if (where === 'here') this.rewritten.add(keyOf(repo, id));
  }

  // How Brain files one on this computer: a new text goes where the old one is.
  async filed(id: string, repo: Repo): Promise<Answer<{ paths: string[]; kind: string }>> {
    const memory = this.get(repo.name, id);
    if (memory === undefined) return failed('unknown', AGAIN);
    const got = await this.facts(memory.text.slice(0, Q_MAX), WIDE, repo, this.o.set.signal);
    if (!got.ok) return failed(got.why, got.text);
    const found = got.value.find((f) => f.id === id);
    const paths = Array.isArray(found?.paths) ? found.paths.filter((p): p is string => typeof p === 'string' && PATH.test(p)) : [];
    if (found?.status !== 'active' || paths.length === 0) return failed('refused', 'Brain did not find it among its active memories on this computer');
    return { ok: true, value: { paths, kind: said(found.kind) } };
  }

  private async recall(q: string, flags: string[], repo: Repo, signal: AbortSignal): Promise<Answer<Memory[]>> {
    const got = await this.facts(q, flags, repo, signal);
    if (!got.ok) return got;
    return { ok: true, value: got.value.flatMap((f) => localMemory(f, repo.name)).filter((m) => flags.includes('--all') || m.status === 'active') };
  }

  // Unlike a search, this counts in Brain as no use of them.
  // shortcut: reading the largest list holds the dashboard for a quarter of a second, until Brain can give the newest alone.
  private async newest(flags: string[], repo: Repo, counts: Memories['counts'], signal: AbortSignal): Promise<Answer<Memory[]>> {
    const got = await tell(['brain', 'memories', 'tree', '--json', ...flags], { ...this.o.set, signal, cwd: repo.dir, limitMs: LIST_TIMES * this.o.limitMs, maxBytes: LIST_BYTES });
    if (!got.ok) return got;
    const list = fieldsOf(got.value);
    if (typeof list.count !== 'number') return failed('unknown', 'no list of memories');
    // One with two paths is in it twice.
    const dated = [...new Map(inList(list).map((f) => [f.id, f])).values()].map((f) => ({ f, at: timeOf(f.created_at) ?? 0 }));
    if (dated.length > 0) counts[repo.name.toLowerCase()] = dated.length;
    return { ok: true, value: dated.sort((a, b) => b.at - a.at).slice(0, NEWEST).flatMap(({ f }) => localMemory(f, repo.name)) };
  }

  private facts(q: string, flags: string[], repo: Repo, signal: AbortSignal): Promise<Answer<Fields[]>> {
    // After `--` a question that starts with a dash stays a question.
    return tell(['brain', 'recall', '--json', '--no-global', ...flags, '--', q], { ...this.o.set, signal, cwd: repo.dir, limitMs: this.o.limitMs })
      .then((got) => {
        if (!got.ok) return got;
        const { facts } = fieldsOf(got.value);
        return Array.isArray(facts) ? { ok: true, value: listOf(facts) } : failed('unknown', 'no list of memories');
      });
  }

  private async list(id: string, repo: string, query: Record<string, string>, region: string | undefined, signal: AbortSignal): Promise<Answer<Memory[]>> {
    // The owner's home region answers for its own repositories only, so it is no guess to make.
    if (region === undefined) return failed('unknown', NOWHERE);
    const got = await ask('/api/v1/brain/repos/' + id + '/memories?' + String(new URLSearchParams(query)), { region }, { ...this.o.set, signal });
    if (!got.ok) return got;
    return Array.isArray(fieldsOf(got.value).items) ? { ok: true, value: onlineMemories(got.value, repo) } : failed('unknown', 'no list of memories');
  }

  // Asked once; an empty or forbidden one again only when the owner asks.
  private async has({ id, repo }: Connected, region: string | undefined, again: boolean): Promise<Answer<boolean>> {
    const before = this.probes.get(id);
    if (before !== undefined) {
      const got = await before;
      if (!(again && got.ok && !got.value)) return got;
    }
    // Every search waits for the same answer, so no search's end stops it.
    const asking = this.list(id, repo, { pageSize: '1' }, region, this.o.set.signal).then((got): Answer<boolean> => {
      if (got.ok) return { ok: true, value: got.value.length > 0 };
      // This route refuses with the word alone, without a number.
      return got.status === 403 || got.status === 404 || got.text === 'Forbidden' ? { ok: true, value: false } : got;
    });
    this.probes.set(id, asking);
    void asking.then((got) => { if (!got.ok) this.probes.delete(id); });
    return asking;
  }

  // Where the owner's project of a repository lives, else what Brain noted.
  private async regions(): Promise<(c: Connected) => string | undefined> {
    const projects = await this.o.projects();
    return (c) => [projects.ok ? projects.value.find((p) => p.owner.toLowerCase() === c.repo.split('/')[0]!.toLowerCase())?.region : undefined, c.region]
      .find((region) => region !== undefined && REGION.test(region));
  }

  // Where a decision on a memory of it goes.
  async place(repo: string): Promise<Answer<{ id: string; region: string }>> {
    const c = this.places.get(repo.toLowerCase());
    const region = c === undefined ? undefined : (await this.regions())(c);
    return region === undefined ? failed('unknown', NOWHERE) : { ok: true, value: { id: c!.id, region } };
  }

  async repositories(again: boolean): Promise<Repositories> {
    const checkouts = await this.o.repos(again);
    const newest = new Map(oneEach(checkouts).map(({ name, github = false }) => [name.toLowerCase(), { repo: name, github, at: null as number | null }]));
    const [{ brain, data, trouble }] = await Promise.all([this.data(checkouts, again), pooled(checkouts, async ({ dir, name }) => {
      const out = await git(dir, ['for-each-ref', '--sort=-committerdate', '--count=1', '--format=%(committerdate:unix)', 'refs/heads'], this.o.set).catch(() => '');
      const row = newest.get(name.toLowerCase())!;
      row.at = Math.max(row.at ?? 0, Number(out.trim()) * 1000) || null;
    })]);
    const dated = [...newest.values()];
    const kinds = [...new Set([...KINDS, ...this.kinds])].sort();
    const { noEgress } = this;
    const failed: Memories['failed'] = trouble === undefined ? [] : [{ repo: '', where: 'here', text: trouble }];
    if (!brain) return { rows: [], brain, noEgress, failed, kinds };
    const connected = noEgress || data === null ? [] : await connectedIn(data, checkouts);
    const online = new Set(connected.map((c) => c.repo.toLowerCase()));
    const here = new Set(dated.map((r) => r.repo.toLowerCase()));
    // What is not from GitHub has its folder elsewhere, under another name.
    const none = async (repo: string, github: boolean): Promise<boolean> => github && data !== null && noneIn(data, repo);
    const rows = (await Promise.all([
      ...dated.map(async ({ repo, at, github }) => ({ repo, here: true, online: online.has(repo.toLowerCase()), at, none: await none(repo, github) })),
      ...connected.filter((c) => !here.has(c.repo.toLowerCase())).map(async ({ repo }) => ({ repo, here: false, online: true, at: null, none: await none(repo, true) })),
    ])).sort((a, b) => Number(b.here) - Number(a.here) || (b.at ?? 0) - (a.at ?? 0) || a.repo.localeCompare(b.repo));
    return { rows, brain, noEgress, failed, kinds };
  }

  async search(name: string, query: MemoryQuery, again: boolean, put: (value: Memories) => void): Promise<Answer<Memories>> {
    // Several repositories can be open at once, so opening one ends nothing.
    if (query.q === '') return { ok: true, value: await this.gather(query, again, this.o.set.signal, put) };
    this.running?.abort();
    const mine = new AbortController();
    this.running = mine;
    this.ended.delete(name);
    const signal = AbortSignal.any([mine.signal, this.o.set.signal]);
    try {
      const value = await this.gather(query, again, signal, put);
      if (!signal.aborted) return { ok: true, value };
      this.ended.add(name);
      return failed('unknown', 'a newer search took the place of this one');
    } finally {
      if (this.running === mine) this.running = null;
    }
  }

  private async gather({ q, repo, kind, all }: MemoryQuery, again: boolean, signal: AbortSignal, put: (value: Memories) => void): Promise<Memories> {
    const rows: Memory[] = [];
    const at = new Map<string, Memory>();
    const wrong: Memories['failed'] = [];
    const asked = { here: 0, online: 0 };
    const { noEgress } = this;
    const newest = q === '';
    const counts: Memories['counts'] = {};
    const shown = (): Memory[] => (newest ? [...rows].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, NEWEST) : rows);
    const wanted = (name: string): boolean => repo === undefined || name.toLowerCase() === repo.toLowerCase();
    let brain = true;
    let pending: Memory[] = [];
    let timer: Promise<void> | null = null;
    let over = false;
    const snapshot = (): Memories => ({ q, rows: shown().map((r) => ({ ...r })), failed: [...wrong], brain, asked: { ...asked }, counts: { ...counts }, noEgress, kinds: [...this.kinds].sort() });
    const flush = (): void => {
      const fresh: Memory[] = [];
      for (const memory of pending) {
        const key = this.file(memory);
        const now = this.get(memory.repo, memory.id)!;
        const have = at.get(key);
        const row = have === undefined ? now : Object.assign(have, now);
        if (have === undefined) {
          at.set(key, row);
          fresh.push(row);
        }
        if (row.kind !== '') this.kinds.add(row.kind);
      }
      pending = [];
      const newest = (group: Memory[]): number => Math.max(...group.map((m) => m.at ?? 0));
      rows.push(...byRepo(fresh).sort((a, b) => newest(b) - newest(a)).flat());
    };
    const arrive = (memories: Memory[]): void => {
      pending.push(...memories);
      timer ??= new Promise((done) => setTimeout(() => {
        timer = null;
        flush();
        // The last batch goes with the whole answer. The newest would change places with each, so they wait.
        if (!newest && !over && !signal.aborted) put(snapshot());
        done();
      }, this.o.batchMs));
    };
    // A missing login is one fact, not one for each repository.
    let shut = false;
    const fail = (name: string, where: Where, why: Failed): void => {
      const whole = why.why === 'signed-out' || why.why === 'missing';
      shut ||= whole && where === 'online';
      const entry = { repo: whole ? '' : name, where, text: why.text };
      if (!wrong.some((w) => w.repo === entry.repo && w.where === where && w.text === entry.text)) wrong.push(entry);
    };

    // The list of repositories looks for both anew; an opening takes what that found.
    const checkouts = await this.o.repos(again && !newest);
    const { brain: there, data, trouble } = await this.data(checkouts, again && !newest);
    brain = there;
    if (trouble !== undefined) fail('', 'here', failed('unknown', trouble));

    const here = async (): Promise<void> => {
      if (!brain) return;
      const flags = [...(all === true ? ['--all'] : []), ...(kind === undefined ? [] : ['--kind=' + kind])];
      await pooled(oneEach(checkouts.filter((r) => wanted(r.name))), async (checkout) => {
        if (signal.aborted) return;
        asked.here += 1;
        const got = await (newest ? this.newest(flags, checkout, counts, signal) : this.recall(q, ['--k', '5', ...flags], checkout, signal));
        if (!got.ok) fail(checkout.name, 'here', got);
        arrive(got.ok ? got.value : []);
      });
      if (!newest || signal.aborted) return;
      flush();
      put(snapshot());
    };

    const online = async (): Promise<void> => {
      if (noEgress || data === null) return;
      const [connected, region] = await Promise.all([connectedIn(data, checkouts), this.regions()]);
      const query = { ...(newest ? { pageSize: String(NEWEST) } : { q, pageSize: '5' }), ...(kind === undefined ? {} : { kind }), ...(all === true ? {} : { status: 'active' }) };
      await pooled(connected.filter((c) => wanted(c.repo)), async (c) => {
        if (signal.aborted || shut) return;
        this.places.set(c.repo.toLowerCase(), c);
        const some = await this.has(c, region(c), again);
        if (!some.ok) fail(c.repo, 'online', some);
        let got: Memory[] = [];
        if (some.ok && some.value && !signal.aborted) {
          asked.online += 1;
          const answer = await this.list(c.id, c.repo, query, region(c), signal);
          if (answer.ok) got = answer.value.filter((m) => all === true || m.status === 'active');
          else fail(c.repo, 'online', answer);
        }
        arrive(got);
      });
    };

    await Promise.all([here(), online()]);
    over = true;
    await timer;
    return snapshot();
  }

  // A memory a search has shown, with what stands before and after it. Both places are asked with its own words, the replaced ones too.
  async chain(id: string, repo: string): Promise<Answer<Chain>> {
    const memory = this.get(repo, id);
    if (memory === undefined) return failed('unknown', AGAIN);
    const q = memory.text.slice(0, Q_MAX);
    const checkouts = await this.o.repos(false);
    const { brain } = await this.data(checkouts, false);
    const unsure: Where[] = [];
    const checkout = checkouts.find((r) => r.name.toLowerCase() === repo.toLowerCase());
    const here = async (): Promise<Memory[]> => {
      if (checkout === undefined || !brain) return [];
      const got = await this.recall(q, WIDE, checkout, this.o.set.signal);
      if (!got.ok) unsure.push('here');
      return got.ok ? got.value : [];
    };
    const online = async (): Promise<Memory[]> => {
      const c = this.places.get(repo.toLowerCase());
      if (c === undefined) return [];
      // Nothing is asked online; what is there stays unknown.
      if (this.noEgress) {
        if (memory.online) unsure.push('online');
        return [];
      }
      const region = (await this.regions())(c);
      if (region === undefined) {
        unsure.push('online');
        return [];
      }
      if (memory.online) {
        const got = await this.list(c.id, memory.repo, { q, pageSize: '20' }, region, this.o.set.signal);
        if (!got.ok) unsure.push('online');
        return got.ok ? got.value : [];
      }
      // Words that are only here are not sent, its id is, and only where there are memories online.
      const some = await this.has(c, region, false);
      if (some.ok && !some.value) return [];
      const got = await ask('/api/v1/brain/repos/' + c.id + '/memories/' + id, { region }, this.o.set);
      if (!got.ok && got.status !== 404) unsure.push('online');
      return got.ok ? onlineMemory(fieldsOf(got.value), memory.repo) : [];
    };
    for (const found of (await Promise.all([here(), online()])).flat()) this.file(found);
    const mine = [...this.seen.keys()].filter((key) => key.startsWith(repo.toLowerCase() + ' '));
    const known = new Map(mine.map((key) => this.get(repo, key.slice(repo.length + 1))!).map((m) => [m.id, m]));
    const self = known.get(id)!;
    // A chain that comes back to itself ends there.
    const passed = new Set([id]);
    const newer: Memory[] = [];
    for (let next = self.next; next !== null && !passed.has(next) && known.has(next); next = newer.at(-1)!.next) {
      passed.add(next);
      newer.push(known.get(next)!);
    }
    const older: Memory[] = [];
    for (let after = [id]; after.length > 0;) {
      const more = [...known.values()].filter((m) => m.next !== null && after.includes(m.next) && !passed.has(m.id));
      for (const m of more) passed.add(m.id);
      older.push(...more);
      after = more.map((m) => m.id);
    }
    return { ok: true, value: { memory: self, newer, older, unsure, noEgress: this.noEgress } };
  }
}
