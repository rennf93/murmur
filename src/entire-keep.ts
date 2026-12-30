// What the owner decides on a memory: online through Entire's service, on this computer through Brain's own command.
// Brain names a memory after its text, so an id always means the words the owner read.

import { FACT, OWNER_REPO, ask, failed, fieldsOf, tell } from './entire-api.js';
import type { Answer, Failed } from './entire-api.js';
import { WRITE_MS } from './entire-act.js';
import { localMemory, onlineMemory } from './entire-memories.js';
import type { Memory, Where } from './entire-memories.js';
import type { EntirePage } from './entire-view.js';
import type { Repo } from './work.js';

const TEXT_BYTES = 16 * 1024;
// What `remember` takes; any other it works out from the text.
const KINDS = ['decision', 'invariant', 'gotcha', 'preference', 'convention'];
const METHOD = { keep: 'POST', replace: 'PATCH', retract: 'DELETE' } as const;

export interface MemoryDecision {
  do: keyof typeof METHOD;
  // owner/name.
  repo: string;
  id: string;
  // Where the window said it is. Nothing is done anywhere else.
  at: Where[];
  // The new one, to replace it.
  text: string;
}

// `half`: what is done already when the rest failed. `new`: the new text is there, and the old one still too.
// Doing it again is safe: what is retracted stays so, and the same text is the same memory.
export type MemoryDone = { ok: true } | (Omit<Failed, 'why'> & { why: Failed['why'] | 'busy'; half?: Where | 'new' });

export const isOnMemory = (body: unknown): boolean => Object.keys(METHOD).includes(String(fieldsOf(body).do));

// Words say what is wrong with it.
export function memoryDecisionOf(body: unknown): MemoryDecision | string {
  const b = fieldsOf(body);
  const what = (Object.keys(METHOD) as Array<keyof typeof METHOD>).find((d) => d === b.do);
  const at = (['online', 'here'] as const).filter((w) => Array.isArray(b.at) && b.at.includes(w));
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (what === undefined) return 'do must be one of ' + Object.keys(METHOD).join(', ');
  if (typeof b.repo !== 'string' || !OWNER_REPO.test(b.repo) || typeof b.id !== 'string' || !FACT.test(b.id)) return 'a decision needs a repository and a memory';
  if (at.length === 0) return 'say where the memory is';
  if (what === 'keep' && !at.includes('online')) return 'only a memory online can be kept';
  if (what === 'replace' && text === '') return 'say what it has to be instead';
  if (Buffer.byteLength(text) > TEXT_BYTES) return 'the text is too long';
  // No command takes one as an argument.
  if (text.includes('\0')) return 'the text holds a zero character';
  return { do: what, repo: b.repo, id: b.id, at, text };
}

const same = (place: string): Failed => failed('refused', place + ' sees no difference between the two texts');

async function online(page: EntirePage, d: MemoryDecision): Promise<Answer<Memory | undefined>> {
  const where = await page.brain.place(d.repo);
  if (!where.ok) return where;
  const got = await ask('/api/v1/brain/repos/' + where.value.id + '/memories/' + d.id + (d.do === 'keep' ? '/accept' : ''),
    { region: where.value.region, method: METHOD[d.do], ...(d.do === 'replace' ? { body: { text: d.text } } : {}) }, { ...page.set, limitMs: WRITE_MS });
  if (!got.ok || d.do !== 'replace') return got.ok ? { ok: true, value: undefined } : got;
  const [next] = onlineMemory(fieldsOf(got.value), d.repo);
  if (next === undefined) return failed('unknown', 'Entire does not name the new memory', { unsure: true });
  return next.id === d.id ? same('Entire') : { ok: true, value: next };
}

const brain = (page: EntirePage, { dir }: Repo, args: string[]): Promise<Answer<unknown>> => tell(['brain', ...args], { ...page.set, cwd: dir, limitMs: WRITE_MS });

// Brain on this computer has no command to replace one: the new text is written, and `retract` takes the old one back.
async function write(page: EntirePage, d: MemoryDecision, checkout: Repo): Promise<Answer<Memory>> {
  const old = await page.brain.filed(d.id, checkout);
  if (!old.ok) return old;
  const { paths, kind } = old.value;
  const got = await brain(page, checkout, ['remember', '--json', '--path=' + paths.join(','), ...(KINDS.includes(kind) ? ['--kind=' + kind] : []), '--', d.text]);
  if (!got.ok) return got;
  const [next] = localMemory(fieldsOf(got.value), d.repo);
  if (next === undefined) return failed('unknown', 'Brain does not name the new memory', { unsure: true });
  return next.id === d.id ? same('Brain') : { ok: true, value: next };
}

async function here(page: EntirePage, d: MemoryDecision): Promise<MemoryDone> {
  const checkout = (await page.repos()).find((r) => r.name.toLowerCase() === d.repo.toLowerCase());
  if (checkout === undefined) return failed('refused', 'no checkout of ' + d.repo + ' is known on this computer');
  let next: Memory | undefined;
  if (d.do === 'replace') {
    const written = await write(page, d, checkout);
    if (!written.ok) return written;
    next = written.value;
    page.settle(d.repo, d.id, 'here', {}, next);
  }
  const got = await brain(page, checkout, ['memories', 'retract', d.id, '--json']);
  if (!got.ok) return next === undefined ? got : { ...got, half: 'new' };
  page.settle(d.repo, d.id, 'here', { status: 'retracted' });
  return { ok: true };
}

export async function decideMemory(page: EntirePage, d: MemoryDecision): Promise<MemoryDone> {
  // So a double press, or two devices, decide once.
  const name = (d.repo + ' ' + d.id).toLowerCase();
  if (page.deciding.has(name)) return { ...failed('refused', 'another decision on it is under way'), why: 'busy' };
  page.deciding.add(name);
  try {
    if (!d.at.includes('online')) return await here(page, d);
    const got = await online(page, d);
    if (!got.ok) return got;
    page.settle(d.repo, d.id, 'online', d.do === 'keep' ? { kept: true } : d.do === 'retract' ? { status: 'retracted' } : { status: 'superseded', next: got.value!.id }, got.value);
    // What is replaced online reaches this computer with Brain's next sync, which murmur never starts.
    if (d.do !== 'retract' || !d.at.includes('here')) return { ok: true };
    const rest = await here(page, d);
    return rest.ok ? rest : { ...rest, half: 'online' };
  } finally {
    page.deciding.delete(name);
  }
}
