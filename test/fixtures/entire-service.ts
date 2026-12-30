// A stand-in for the entire command that answers by its words, and invented answers in the shapes Entire's service gives.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EntirePage } from '../../src/entire-view.js';
import type { Asked, EntirePageOptions } from '../../src/entire-view.js';
import { fakeTool } from './tools.js';
import type { Call } from './tools.js';

export interface Reply {
  // JSON, or text as it is.
  out?: unknown;
  err?: string;
  // As Brain on this computer says no.
  brainErr?: string;
  code?: number;
  // Never answers.
  hang?: boolean;
  // What is answered from then on.
  then?: Record<string, Reply>;
}

export const ID = (n: number): string => '01HZ' + String(n).padStart(22, '0');
export const SHA = (n: number): string => n.toString(16).padStart(40, 'a');
export const FACT_ID = (n: number): string => 'fact:' + n.toString(16).padStart(24, '0');
export const DAY = 86_400_000;
export const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

// A question by its path, after its method where that is not GET; any other command by its words. What has no answer is not found.
// An answer of one folder only goes under its name: 'harbor: brain path'.
export function fakeService(bin: string): { answer: (replies: Record<string, Reply>) => void; calls: () => Call[]; asked: () => string[] } {
  const file = join(bin, 'entire.answers.json');
  let all: Record<string, Reply> = {};
  const answer = (replies: Record<string, Reply>): void => {
    all = { ...all, ...replies };
    writeFileSync(file, JSON.stringify(all));
  };
  answer({});
  const { calls } = fakeTool(bin, 'entire', `const key = ${String(keyOf)}(args);
const all = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
const reply = all[require('path').basename(process.cwd()) + ': ' + key] ?? all[key] ?? { code: 1, out: { title: 'Not Found', status: 404, detail: 'not found' } };
if (reply.then) fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ ...all, ...reply.then }));
if (reply.err) process.stderr.write(reply.err);
if (reply.brainErr) process.stderr.write(JSON.stringify({ code: 'command_failed', message: reply.brainErr }, null, 2) + '\\n');
if (reply.out !== undefined) process.stdout.write(typeof reply.out === 'string' ? reply.out : JSON.stringify(reply.out));
if (reply.hang) setInterval(() => {}, 1e6);
else process.exitCode = reply.code ?? 0;`);
  return { answer, calls, asked: () => calls().map((c) => keyOf(c.args)) };
}

function keyOf(args: string[]): string {
  if (args[0] !== 'api') return args.join(' ');
  const at = args.indexOf('-X');
  return (at < 0 ? '' : args[at + 1] + ' ') + args.at(-1)!;
}

export const ACCOUNT = ID(900);
export const signedIn = { out: { logged_in: true, account_id: ACCOUNT, user: 'github:ada' } };
export const signedOut = { out: { logged_in: false, available_contexts: 0 } };

export const project = (n: number, owner: string): object =>
  ({ id: ID(n), name: owner, region: 'us', apiUrl: 'https://us.example.com', reference: { forge_prefix: 'gh', host: 'gh', project: owner } });

export const listPath = (n: number, more = ''): string => '/api/v1/trails?projectId=' + ID(n) + '&status=open&phase=building&pageSize=100' + more;

// One review as a list has it.
export function trail(number: number, change: Record<string, unknown> = {}, more: Record<string, unknown> = {}): object {
  return {
    id: ID(1000 + number), number: 400 + number, status: 'open', phase: 'building', authorAccountId: ACCOUNT, ...more,
    changes: [{
      id: ID(2000 + number), repositoryId: ID(50), repository: 'harbor', branch: 'feat/tides', base: 'main', ghPrId: 100 + number, number, title: 'Show the tides',
      status: 'open', hasCodeChanges: true, lastActivityAt: ago(DAY), readiness: 'in_review', mergeability: { conflict_status: 'clean', head_sha: SHA(1), forge_merge_block: null }, ...change,
    }],
  };
}

export const gate = (key: string, status = 'passed', more: Record<string, unknown> = {}): object =>
  ({ gate_key: key, gate_type: key, blocking: true, status, outcome: status, state: 'evaluated', rationale: key + ' ' + status, reviewers: [], value: {}, ...more });

export const approvals = (status: string, approved: number, reviewers: object[] = []): object => gate('approvals', status, { value: { approved, required: 1 }, reviewers });

const enabled = { state: 'enabled', reason: null };
const unavailable = { state: 'unavailable', reason: 'not_applicable' };

// The same review, asked for by its number.
export function detail(number: number, more: Record<string, unknown> = {}, actions: Record<string, object> = {}, merge: Record<string, unknown> = {}): object {
  return {
    id: ID(2000 + number), number, title: 'Show the tides', status: 'open', branch: 'feat/tides', base: 'main', ready_for_review: true, has_code_changes: true, gh_pr_id: 100 + number, head_sha: SHA(1),
    actions: { approve: enabled, withdraw_approval: unavailable, merge: { state: 'blocked', reason: 'gates' }, merge_with_bypass: unavailable, edit_memories: enabled, ...actions },
    mergeability: { conflict_status: 'clean', head_sha: SHA(1), gates: [approvals('pending', 0), gate('findings')], forge_merge_block: null, ...merge },
    ...more,
  };
}

export const onlineMemory = (n: number, more: Record<string, unknown> = {}): object => ({
  factId: FACT_ID(n), text: 'The harbor opens at six', kind: 'gotcha', status: 'active', supersededBy: '', accepted: false, recordCreatedAt: '2026-12-01T10:00:00.000Z',
  provenance: [{ sessionId: '', commit: '' }, { sessionId: 'session-1', commit: SHA(1) }], ...more,
});

// Waits without a sleep; `tick` moves a fake clock meanwhile. It gives up after a minute, so that no loop outlives its test.
export async function until(ok: () => boolean, tick: () => void = () => {}): Promise<void> {
  for (const end = performance.now() + 60_000; !ok(); tick()) {
    if (performance.now() > end) throw new Error('nothing more happens');
    await new Promise((go) => setImmediate(go));
  }
}

// The page's half in the dashboard, on a stand-in for entire in `bin` and a broker that knows nothing.
export function entirePage(bin: string, home: string, more: Partial<EntirePageOptions> = {}): EntirePage & { told: string[]; next: Array<() => void> } {
  const told: string[] = [];
  const next: Array<() => void> = [];
  const page = new EntirePage({
    env: { PATH: bin + ':' + process.env.PATH!, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null' }, dirs: [], limitMs: 20_000, brainMs: 20_000, batchMs: 0, home: join(bin, 'murmur'),
    request: async <T>() => ({ peers: [], commits: [], handles: {} }) as T,
    changed: (part) => {
      told.push(part);
      next.splice(0).forEach((go) => go());
    },
    ...more,
  });
  return Object.assign(page, { told, next });
}

// What a page has in the end: it looks again whenever it is told.
export async function settled<T>(page: { next: Array<() => void> }, look: () => Asked<T>): Promise<Asked<T>> {
  for (let got = look(); ; got = look()) {
    if (!got.asking) return got;
    await new Promise<void>((go) => page.next.push(go));
  }
}

export interface Stand {
  entire: ReturnType<typeof fakeService>;
  page: ReturnType<typeof entirePage>;
  broker: (msg: Record<string, unknown>) => unknown;
  // `tick` moves a fake clock meanwhile.
  settled<T>(look: () => Asked<T>, tick?: () => void): Promise<Asked<T>>;
}

// A page of its own in front of a stand-in of its own; `vars` are added to its environment.
export function stand(root: string, more: Partial<EntirePageOptions> = {}, vars: NodeJS.ProcessEnv = {}): Stand {
  const bin = mkdtempSync(join(root, 'bin'));
  const page = entirePage(bin, root, { request: async <T>(msg: object) => made.broker(msg as Record<string, unknown>) as T, ...more });
  Object.assign(page.set.env!, vars);
  const made: Stand = {
    entire: fakeService(bin), page,
    broker: () => ({ peers: [], commits: [], handles: {} }),
    async settled(look, tick) {
      if (tick === undefined) return settled(page, look);
      await until(() => !look().asking, tick);
      return look();
    },
  };
  return made;
}
