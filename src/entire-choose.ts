// The rules of `murmur entire setup` and `off`, one set for the terminal and the dashboard. Asking and printing stay with them.
import { rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { inspect, readEntire, writeEntire } from './entire.js';
import type { EntireFile, Found, FoundRepo, Picked, Place } from './entire.js';
import { block, readObject, replaceFile } from './jsonfile.js';
import type { ToolOptions } from './models.js';
import { MurmurError } from './protocol.js';
import type { StatusResult } from './protocol.js';
import { findRepos, repoAt } from './work.js';

// A repository as it is offered: place, remote and whole are what Enter keeps.
export interface Offer { repo: FoundRepo; before: Picked | undefined; ours: boolean; asIs: boolean; place: Place; remote?: string; whole: boolean }
export interface Above { folder: string; repos: FoundRepo[]; picked: boolean }
export interface Listed { before: EntireFile; found: Found; records: boolean; above: Above[]; repos: Offer[] }
export interface Choice { offer: Offer; place: Place; remote?: string; whole: boolean; same: boolean }
export interface Plan { before: EntireFile; mode: 'compare' | 'record'; repos: Offer[]; choices: Choice[]; unpicked: string[]; folders: Above[]; words?: string[]; writes: string[] }
export interface Problem { name: string; why: string; left?: Array<{ file: string; why: string; lines?: string[] }> }

const REMOTE = /^(github|gitlab):[^/\s]+\/[^/\s]+$/;
export const isRemote = (v: unknown): v is string => typeof v === 'string' && REMOTE.test(v);

// Where the sessions of this computer were started, the folder with the most of them first. withinMs: only those active since.
export function foldersOf(peers: StatusResult['peers'], withinMs = Infinity): string[] {
  const times = new Map<string, number>();
  for (const { cwd, machine, lastActivityAgeMs } of peers) {
    if (cwd !== null && machine === hostname() && (withinMs === Infinity || (lastActivityAgeMs ?? Infinity) <= withinMs)) times.set(cwd, (times.get(cwd) ?? 0) + 1);
  }
  return [...times].sort((a, b) => b[1] - a[1]).map(([cwd]) => cwd);
}

export function saysOf(repo: FoundRepo, before: Picked | undefined): string {
  // Entire names a place also where murmur uploads nothing. With an automatic upload Entire itself still sends there.
  const stays = before?.place === 'here' && repo.upload !== 'automatic';
  return [
    // With Entire off nothing is made, so nothing goes anywhere.
    ...(repo.enabled
      ? ['Entire is on, with ' + (repo.settings === 'project' ? 'committed settings' : 'local settings only'),
        stays ? 'checkpoints stay on this computer' : 'checkpoints go to ' + (repo.goesTo ?? 'no known place'), 'upload ' + repo.upload]
      : ['Entire is off']),
    'Entire\'s Git hooks ' + (repo.hooked ? 'are' : 'are not') + ' in ' + (repo.hooksOutside ? 'a folder outside the repository' : 'its hooks folder'),
    repo.recorder === null ? 'no hook of Claude Code records it' : 'recorded by the ' + repo.recorder + '\'s own hooks',
  ].join(', ');
}

// Set up by murmur: what the journal holds.
const journalOf = (file: EntireFile): Set<string> => new Set(file.changes.flatMap((c) => (c.repo === null ? [] : [c.repo])));

function offerOf(repo: FoundRepo, before: Picked | undefined, ours: boolean): Offer {
  if (repo.settings !== null && !ours) return { repo, before, ours, asIs: true, place: 'as-is', whole: false };
  const kept = ours && before !== undefined && before.place !== 'as-is' ? before : undefined;
  return {
    repo, before, ours, asIs: false, place: kept?.place ?? 'here', whole: ours && repo.settings === 'project',
    ...(kept?.remote === undefined ? {} : { remote: kept.remote }),
  };
}

export async function listed(home: string, sessions: string[], opts: ToolOptions = {}): Promise<Listed> {
  const before = readEntire(home);
  const earlier = new Map(before.repos.map((r) => [r.shared, r]));
  const journal = journalOf(before);
  // What is picked is listed also when no session runs there now: the answer replaces it.
  const folders = [...new Set([...sessions, ...before.folders])];
  const found = await inspect([...new Set([...folders, ...before.repos.map((r) => r.dir)])], opts);
  const named = new Set([...journal, ...before.repos.filter((r) => !before.folders.includes(dirname(r.dir))).map((r) => r.shared)]);
  // The folders that are no repository themselves but hold some.
  const holding: string[] = [];
  for (const folder of folders) {
    const repo = await repoAt(folder, opts);
    if (repo === null) holding.push(folder);
    else named.add(repo.shared);
  }
  // Only lying in such a folder, one without a commit or in a hidden folder (a tool's own) has nothing to record.
  const offered = found.repos.filter((r) => named.has(r.shared) || !(r.empty || basename(r.dir).startsWith('.')));
  const above: Above[] = [];
  for (const folder of holding) {
    const inside = new Set((await findRepos(folder, opts)).map((r) => r.shared));
    const repos = offered.filter((r) => inside.has(r.shared) && dirname(r.dir) === folder);
    if (repos.length > 0) above.push({ folder, repos, picked: before.folders.includes(folder) });
  }
  return {
    before, found, above,
    records: found.user || found.repos.some((r) => r.recorder !== null),
    repos: offered.map((r) => offerOf(r, earlier.get(r.shared), journal.has(r.shared))),
  };
}

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
const textsOf = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null);
const NO_ANSWER = { reason: 'not an answer to that question' };

// What is left out of an entry is what Enter keeps.
function choiceOf(offer: Offer, entry: Fields): Choice | { reason: string } {
  if (offer.asIs) {
    return (entry.place ?? 'as-is') === 'as-is' && !entry.whole ? { offer, place: 'as-is', whole: false, same: false }
      : { reason: offer.repo.name + ': Entire was set up there by somebody else; close this window and open it again' };
  }
  const place = entry.place ?? offer.place;
  const whole = entry.whole ?? offer.whole;
  if ((place !== 'here' && place !== 'private' && place !== 'code') || typeof whole !== 'boolean') return NO_ANSWER;
  const remote = place === 'private' ? entry.remote ?? offer.remote : undefined;
  if (place === 'private' && !isRemote(remote)) return { reason: offer.repo.name + ': name the repository as github:owner/name or gitlab:owner/name' };
  const { ours, before, repo } = offer;
  const same = ours && before !== undefined && before.place !== 'as-is' && repo.hooked && before.place === place && before.remote === remote && offer.whole === whole;
  return { offer, place, ...(remote === undefined ? {} : { remote: remote as string }), whole, same };
}

function willWrite({ offer: { repo, ours }, place, whole, same }: Choice): string {
  if (place === 'as-is') return repo.name + ': nothing is written there';
  if (same) return repo.name + ': stays as it is';
  return repo.name + ': ' + (ours ? 'murmur takes its setup back first, then writes ' : '') +
    (whole ? '.claude/settings.json, .entire/settings.json, .entire/.gitignore and .entire/settings.local.json' : '.entire/settings.local.json, .entire/ in .git/info/exclude') +
    ', the manual upload policy and Entire\'s Git hooks';
}

// The answer can come from a browser: only what is in the list is taken, and no path of the answer is used.
export function planOf(list: Listed, answer: unknown): Plan | { reason: string } {
  const { mode, folders, repos, words } = fieldsOf(answer);
  if (mode !== 'compare' && mode !== 'record') return typeof mode === 'string' ? { reason: 'not a choice: ' + mode } : NO_ANSWER;
  const named = textsOf(folders);
  if (named === null || !Array.isArray(repos)) return NO_ANSWER;
  const offers = new Map(list.repos.map((o) => [o.repo.shared, o]));
  const entries = new Map<string, Fields>();
  for (const entry of repos.map(fieldsOf)) {
    if (typeof entry.shared !== 'string') return NO_ANSWER;
    if (!offers.has(entry.shared)) return { reason: 'not a choice: ' + entry.shared };
    entries.set(entry.shared, entry);
  }
  const picks: Above[] = [];
  for (const folder of named) {
    const above = list.above.find((a) => a.folder === folder);
    if (above === undefined) return { reason: 'not a choice: ' + folder };
    picks.push(above);
  }
  const chosen = [...new Set([...entries.keys(), ...picks.flatMap((a) => a.repos.map((r) => r.shared))])];
  if (chosen.length === 0 && offers.size > 0) return { reason: 'pick at least one repository' };

  const plan: Plan = { before: list.before, mode, repos: chosen.map((shared) => offers.get(shared)!), choices: [], unpicked: [], folders: picks, writes: [] };
  plan.unpicked = [...journalOf(list.before)].filter((shared) => !chosen.includes(shared));
  if (mode === 'record') {
    for (const offer of plan.repos) {
      const choice = choiceOf(offer, entries.get(offer.repo.shared) ?? {});
      if ('reason' in choice) return choice;
      plan.choices.push(choice);
    }
    if (words !== undefined) {
      const given = textsOf(words);
      if (given === null) return NO_ANSWER;
      if (given.some((w) => [...w.trim()].length < 3)) return { reason: 'a word needs at least 3 characters' };
      if (given.some((w) => w !== w.trim())) return { reason: 'a word has no spaces around it' };
      plan.words = given;
    }
  }
  const nameOf = (shared: string): string => list.before.repos.find((r) => r.shared === shared)?.name ?? shared;
  plan.writes = [
    ...plan.unpicked.map((shared) => nameOf(shared) + ': murmur takes its setup back'),
    ...plan.choices.map(willWrite),
    ...(plan.words === undefined ? [] : [String(plan.words.length) + (plan.words.length === 1 ? ' word' : ' words') + ' of yours into Entire\'s settings of your user']),
  ];
  return plan;
}

export class Busy extends MurmurError {}

const HOUR = 3_600_000;
function runs(pid: unknown): boolean {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// One change at a time, of the terminal or the dashboard: two that mix leave Git hooks behind that off does not know of.
async function alone<T>(home: string, run: () => Promise<T>): Promise<T> {
  const file = join(home, 'entire-changing.json');
  replaceFile(home, file, block, () => {
    const other = readObject(file);
    // One that died leaves its id, which another program can get later.
    if (Date.now() - Number(other?.at) < HOUR && runs(other?.pid)) throw new Busy('bad_request', 'murmur is still changing the setup');
    return [{ pid: process.pid, at: Date.now() }, null];
  });
  try {
    return await run();
  } finally {
    rmSync(file, { force: true });
  }
}

const stampOf = (file: EntireFile): string => JSON.stringify([file.mode, file.repos, file.folders, [...journalOf(file)]]);

// A reason: nothing was changed. Else what did not work, and for how many repositories the mode is on.
export const carryOut = (home: string, plan: Plan, opts: ToolOptions = {}): Promise<{ reason: string } | { on: number; problems: Problem[] }> =>
  alone(home, async () => (stampOf(readEntire(home)) === stampOf(plan.before) ? change(home, plan, opts) : { reason: 'the setup changed in the meantime; start again' }));

async function change(home: string, plan: Plan, opts: ToolOptions): Promise<{ reason: string } | { on: number; problems: Problem[] }> {
  const { setUp, setWords, takeBack } = await import('./entire-setup.js');
  const { mode, choices, unpicked, words } = plan;
  // Before anything else: a word must be in place when the first event is recorded.
  if (words !== undefined) {
    const refused = await setWords(home, words, opts);
    if (refused !== null) return refused;
  }
  const earlier = new Map(readEntire(home).repos.map((r) => [r.shared, r]));
  // Not picked while it is changed, or an event could write into what is being taken back.
  const changing = new Set([...unpicked, ...choices.filter((c) => c.place !== 'as-is' && !c.same).map((c) => c.offer.repo.shared)]);
  writeEntire(home, (now) => ({ ...now, repos: now.repos.filter((r) => !changing.has(r.shared)) }));
  const problems: Problem[] = [];
  const back = async (name: string, shared: string): Promise<boolean> => {
    const left = await takeBack(home, shared);
    if (left.length > 0) problems.push({ name, why: 'its earlier setup could not be taken back', left });
    return left.length === 0;
  };
  for (const shared of unpicked) await back(earlier.get(shared)?.name ?? shared, shared);
  const repos: Picked[] = [];
  const picked = ({ dir, shared, name }: FoundRepo, place: Place, remote?: string): void => {
    repos.push({ dir, shared, name, place, since: 0, ...(remote === undefined ? {} : { remote }) });
  };
  // compare changes nothing, so what murmur set up keeps its place for the next record.
  if (mode === 'compare') for (const { repo, ours, before } of plan.repos) picked(repo, ours ? (before?.place ?? 'as-is') : 'as-is', before?.remote);
  for (const { offer: { repo, ours }, place, remote, whole, same } of choices) {
    if (place !== 'as-is' && !same) {
      if (ours && !(await back(repo.name, repo.shared))) continue;
      const refused = await setUp(home, repo, { place, whole, ...(remote === undefined ? {} : { remote }) }, opts);
      if (refused !== null) {
        problems.push({ name: repo.name, why: refused.reason });
        continue;
      }
    }
    picked(repo, place, remote);
  }
  const covered = plan.folders.filter((f) => f.repos.some((r) => repos.some((p) => p.shared === r.shared))).map((f) => f.folder);
  writeEntire(home, (now) => ({ ...now, mode, repos, folders: covered }));
  return { on: repos.length, problems };
}

export async function turnOff(home: string): Promise<Array<{ file: string; why: string; lines?: string[] }>> {
  const { takeBack } = await import('./entire-setup.js');
  return alone(home, () => {
    // Off first: an event in between could copy the settings into a worktree again.
    writeEntire(home, (now) => ({ ...now, mode: 'off' }));
    return takeBack(home, null);
  });
}
