// The search goes on where murmur's own messages end: Entire Brain on this computer, then Entire's search service.
// What comes back is text of past sessions, so every result is one short line.

import { findTool, hideKeys, oneLine, plainLine, runTool } from './models.js';
import type { ToolOptions } from './models.js';
import type { Deeper } from './protocol.js';
import { findRepos, repoAt } from './work.js';

const BRAIN_MS = 2000;
const ONLINE_MS = 6000;
const LINE_MAX = 200;
const NOTE_MAX = 120;
// Whole session and conversation ids, so they can be opened.
const ID_MAX = 48;

export interface DeeperOptions extends ToolOptions {
  brainMs?: number;
  onlineMs?: number;
}

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
const first = (...values: unknown[]): string => values.find((v): v is string => typeof v === 'string' && v !== '') ?? '';

interface Hit {
  line: string;
  // All its text, to see which words it holds.
  text: string;
}

function hit(parts: { source: string; kind: unknown; id: unknown; repo?: unknown; date: unknown; title: string }, all: Fields): Hit {
  const id = first(parts.id);
  const line = [parts.source, first(parts.kind), /^[0-9a-f]{40,}$/.test(id) ? id.slice(0, 10) : id.slice(0, ID_MAX), first(parts.repo),
    /^\d{4}-\d\d-\d\d/.exec(first(parts.date))?.[0], hideKeys(parts.title)].filter(Boolean).join(' | ');
  return { line: plainLine(line, LINE_MAX), text: Object.values(all).filter((v) => typeof v === 'string').join(' ').toLowerCase() };
}

// Brain gives no title: a memory says it in its text, a document in its heading and excerpt.
const brainHit = (r: Fields): Hit => hit({ source: 'Brain', kind: r.source, id: r.id, date: r.created_at, title: first(r.text, [first(r.heading), first(r.excerpt)].filter(Boolean).join(': ')) }, r);

// Commits and sessions as seen live; checkpoints and pull requests were not, so every field may be missing.
const entireHit = (r: Fields): Hit => hit({ source: 'Entire', kind: r.type, id: r.id, repo: r.repo, date: r.date, title: first(r.title, r.snippet, r.description) }, r);

interface Step {
  hits: Hit[];
  note?: string;
}

async function ask(name: string, args: (limitMs: number) => Promise<string[]>, limitMs: number, cwd: string, read: (r: Fields) => Hit, opts: DeeperOptions): Promise<Step> {
  const note = (why: string): Step => ({ hits: [], note: oneLine(name + ': ' + why, NOTE_MAX) });
  const tool = findTool('entire', opts);
  if (tool === null) return note('entire was not found on this computer');
  const from = Date.now();
  const slow = 'did not answer in ' + String(limitMs / 1000) + ' s';
  try {
    const argv = await args(limitMs);
    // What it took to get the arguments comes off the same limit.
    const left = limitMs - (Date.now() - from);
    if (left <= 0) return note(slow);
    const run = await runTool(tool.file, argv, { cwd, env: tool.env, limitMs: left });
    if (run.code !== 0) return note((run.err.trim() || run.out.trim()).split('\n')[0]!.replace(/^error: /i, '') || 'ended with code ' + String(run.code));
    const answer = fieldsOf(JSON.parse(run.out));
    // Brain says nothing is here for it: no result and no failure.
    if (answer.results === undefined && answer.blind_spot !== undefined) return { hits: [] };
    if (!Array.isArray(answer.results)) return note('gave an answer that cannot be read');
    return { hits: answer.results.map(fieldsOf).filter((r) => Object.keys(r).length > 0).map(read) };
  } catch (error) {
    if (error instanceof SyntaxError) return note('gave an answer that cannot be read');
    const why = (error as Error).message;
    return note(why.startsWith('did not answer') ? slow : why);
  }
}

export async function goDeeper(question: string, places: Deeper, opts: { both: boolean; cwd: string; repos?: string[]; brainDirs?: string[] }, set: DeeperOptions = {}): Promise<{ lines: string[]; notes: string[] }> {
  // Brain answers for the folder it is asked in: several are asked at once, inside the one limit.
  const brain = async (): Promise<Step> => {
    if (!places.brain) return { hits: [] };
    const dirs = opts.brainDirs ?? [opts.cwd];
    if (dirs.length === 0) return { hits: [], note: 'Brain: no repository of these commits is on this computer' };
    // The options stand before --, or Brain takes them for more questions.
    const each = await Promise.all(dirs.map((dir) => ask('Brain', async () => ['brain', 'query', '--json', '--limit', '3', '--', question], set.brainMs ?? BRAIN_MS, dir, brainHit, set)));
    const hits = new Map(each.flatMap((s) => s.hits).map((h) => [h.line, h]));
    const notes = [...new Set(each.flatMap((s) => s.note ?? []))];
    return { hits: [...hits.values()], ...(notes.length === 0 ? {} : { note: notes.join('; ') }) };
  };
  const online = async (): Promise<Step> => {
    if (!places.online) return { hits: [] };
    return ask('Entire', async (limitMs) => {
      const git = { ...(set.env ? { env: set.env } : {}), signal: AbortSignal.timeout(limitMs) };
      // Entire searches the repository it stands in; from a folder of repositories they are named.
      const repos = opts.repos ?? ((await repoAt(opts.cwd, git)) ? [] : (await findRepos(opts.cwd, git)).map((r) => r.name).filter((n) => n.includes('/')));
      return ['search', '--json', '--compact', '--limit', '5', '--types', 'commits,sessions,checkpoints,prs', ...repos.flatMap((r) => ['--repo', r]), '--', question];
    }, set.onlineMs ?? ONLINE_MS, opts.cwd, entireHit, set);
  };

  let steps: Step[];
  if (opts.both) {
    steps = await Promise.all([brain(), online()]);
  } else {
    const words = question.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
    const near = await brain();
    steps = near.hits.some((h) => words.every((word) => h.text.includes(word))) ? [near] : [near, await online()];
  }
  return { lines: steps.flatMap((s) => s.hits.map((h) => h.line)), notes: steps.flatMap((s) => s.note ?? []) };
}
