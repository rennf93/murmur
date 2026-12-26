import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { handoffLocal } from '../src/handoff-local.js';
import type { LocalOptions } from '../src/handoff-local.js';
import { AT, result, session } from './fixtures/handoff-page.js';
import { commit, git, newRepo, runOut } from './fixtures/tools.js';
import type { HandoffLocal } from '../src/protocol.js';

let root = '';
let home = '';
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'murmur-handoff-')));
  home = join(root, 'home');
  mkdirSync(home);
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
afterEach(() => { vi.useRealTimers(); });

const SINCE = AT - 2 * 86_400_000;
const iso = (at: number): string => new Date(at).toISOString();

describe('typed words', () => {
  const human = { kind: 'human' };
  const user = (content: unknown, over: object = {}): object => ({ type: 'user', origin: human, timestamp: iso(AT), message: { role: 'user', content }, ...over });
  const queued = (prompt: unknown, over: object = {}, record: object = {}): object =>
    ({ type: 'attachment', timestamp: iso(AT), attachment: { type: 'queued_command', prompt, origin: human, ...over }, ...record });

  let n = 0;
  function transcript(records: Array<object | string>): string {
    const file = join(root, 't' + String((n += 1)) + '.jsonl');
    writeFileSync(file, records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n'));
    return file;
  }
  async function typedOf(transcripts: string[], opts: LocalOptions = {}, over: object = {}): Promise<HandoffLocal['typed']> {
    const r = result({ since: SINCE, session: session({ cwd: join(root, 'gone'), transcripts, ...over }) });
    return (await handoffLocal(r, { home, ...opts })).typed;
  }
  const typed = (records: Array<object | string>): Promise<HandoffLocal['typed']> => typedOf([transcript(records)]);
  const texts = async (records: Array<object | string>): Promise<string[]> => (await typed(records))!.items.map((i) => i.text);

  it.each<[string, object, string[]]>([
    ['a message', user('go on'), ['go on']],
    ['a list of parts, only its text', user([{ type: 'text', text: 'one' }, { type: 'image', text: 'no' }, { type: 'text', text: 'two' }]), ['one two']],
    ['a queued message', queued('later'), ['later']],
    ['a queued message marked on the record', queued('later', { origin: undefined }, { origin: human }), ['later']],
    ['a hook', user('x', { origin: { kind: 'hook' } }), []],
    ['a notification', user('x', { origin: { kind: 'task-notification' }, quoted: { origin: human } }), []],
    ['a peer', user('x', { origin: { kind: 'peer' }, quoted: { origin: human } }), []],
    ['a summary', user('x', { origin: undefined, isCompactSummary: true, quoted: { origin: human } }), []],
    ['a tool result', user([{ type: 'tool_result', content: 'x' }], { origin: undefined, toolUseResult: { origin: human } }), []],
    ['no origin at all', user('"origin":{"kind":"human"} x', { origin: undefined }), []],
    ['an answer of the model', user('x', { type: 'assistant' }), []],
    ['another attachment', queued('x', { type: 'file' }), []],
    ['text that was not typed', user('x', { textNotTyped: true }), []],
    ['an accepted suggestion', queued('x', { promptSource: 'suggestion_accepted' }), []],
    ['a slash command', user('<command-message>go</command-message>\n<command-name>/go</command-name>'), []],
    ['talk about a command', user('why <command-name> here'), ['why <command-name> here']],
    ['a picture alone', user([{ type: 'image' }]), []],
    ['a picture alone, as a mark', user('[Image #1] [Image: source: a.png]'), []],
    ['a system reminder', user('a <system-reminder>\nrules\n</system-reminder> b'), ['a b']],
    ['output of a command', user('<bash-stdout>out</bash-stdout><bash-stderr>err</bash-stderr>'), []],
    ['a command', user('<bash-input>git push</bash-input>'), ['ran: git push']],
    ['a pasted block', user('see <pasted_content id="1">secret stuff</pasted_content id="1"> ok'), ['see [pasted text left out] ok']],
    ['a pasted block never closed', user('see <pasted_content id="1">stuff'), ['see [pasted text left out]']],
    ['a reminder never closed', user('a <system-reminder>rules'), ['a']],
    ['a command never closed', user('a <bash-input>rm'), ['a']],
    ['a heading, a fence, a key and an escape', user('# H\n```\n\x1b[31mred\u200b sk-abc123DEF456ghi'), ['# H ``` red [hidden]']],
    ['an old record', user('x', { timestamp: iso(SINCE - 1) }), []],
    ['a record without a time', user('x', { timestamp: undefined }), []],
  ])('of %s', async (_, record, expected) => {
    expect(await texts([record])).toEqual(expected);
  });

  it('passes over a line that cannot be read', async () => {
    expect(await texts(['{"origin":{"kind":"human"', user('after')])).toEqual(['after']);
  });

  it('counts the same words in both places within a minute once', async () => {
    const at = (s: number): object => ({ timestamp: iso(AT + s * 1000) });
    expect(await texts([queued('yes', {}, at(0)), user('yes', at(30))])).toEqual(['yes']);
    expect(await texts([queued('yes', {}, at(0)), user('yes', at(61))])).toEqual(['yes', 'yes']);
    expect(await texts([user('yes', at(0)), user('yes', at(1))])).toEqual(['yes', 'yes']);
    expect(await texts([queued('yes', {}, at(0)), user('no', at(1))])).toEqual(['no', 'yes']);
  });

  it('keeps the newest 100 and counts all', async () => {
    const got = await typed(Array.from({ length: 101 }, (_, i) => user('m' + String(i), { timestamp: iso(AT + i) })));
    expect([got!.total, got!.items.length, got!.items[0]!.text]).toEqual([101, 100, 'm100']);
  });

  it('hides keys on the whole text before it cuts, and keeps a pair whole', async () => {
    const [key, pair] = (await typed([
      user('x'.repeat(288) + ' sk-abc123DEF456ghi', { timestamp: iso(AT + 1) }),
      user('y'.repeat(299) + '\u{1f600}'),
    ]))!.items;
    expect(key!.text).not.toContain('sk-');
    expect(key!.cut).toBeUndefined();
    expect([pair!.text, pair!.cut]).toEqual(['y'.repeat(299), true]);
  });

  it('reads all transcripts, one that cannot be read aside', async () => {
    const files = [transcript([user('new', { timestamp: iso(AT + 1) })]), '/nowhere/t.jsonl', transcript([user('old')])];
    expect((await typedOf(files))!.items.map((i) => i.text)).toEqual(['new', 'old']);
  });

  it('counts words that a resumed session copied once', async () => {
    const again = user('yes', { timestamp: iso(AT + 1000) });
    const got = await typedOf([transcript([user('yes'), again]), transcript([user('yes')])]);
    expect(got!.total).toBe(2);
  });

  it('reads the newest first and of all together only so many bytes', async () => {
    const newest = transcript([user('newest', { timestamp: iso(AT + 2) })]);
    const older = transcript([user('cut off'), user('end', { timestamp: iso(AT + 1) })]);
    const room = statSync(newest).size + JSON.stringify(user('end', { timestamp: iso(AT + 1) })).length + 5;
    const got = await typedOf([newest, older, transcript([user('not reached')])], { typedBytes: room });
    expect(got!.items.map((i) => i.text)).toEqual(['newest', 'end']);
  });

  it.each([['another CLI', { client: 'codex' as const }], ['no folder', { cwd: null }]])('shows when the newest run is of %s', async (_, over) => {
    expect((await typedOf([transcript([user('x')])], {}, over))!.total).toBe(1);
  });

  it.each([
    ['no transcript', { transcripts: [] }],
    ['only one that is not there', { transcripts: ['/nowhere/t.jsonl'] }],
    ['another computer', { here: false }],
  ])('is missing with %s', async (_, over) => {
    const file = join(home, 'one.jsonl');
    writeFileSync(file, JSON.stringify(user('x')));
    const r = result({ since: SINCE, session: session({ cwd: root, transcripts: [file], ...over }), files: [file] });
    const got = await handoffLocal(r, { home });
    expect(got.typed).toBeUndefined();
    if ('here' in over) expect(got).toEqual({ trees: [], quiet: 0, unread: [], files: { total: 0, items: [] }, pages: { total: 0, items: [] }, said: { total: 0, items: [] } });
  });
});

describe('what the session wrote', () => {
  const at = (ms: number): { timestamp: string } => ({ timestamp: iso(AT + ms) });
  const closing = (text: string, over: object = {}, reason = 'end_turn'): object =>
    ({ type: 'assistant', ...at(0), message: { stop_reason: reason, content: [{ type: 'thinking', thinking: 'no' }, { type: 'text', text }] }, ...over });
  const summary = (content: unknown, over: object = {}): object => ({ type: 'user', isCompactSummary: true, ...at(0), message: { content }, ...over });
  const result_ = (toolUseResult: object, over: object = {}): object => ({ type: 'user', toolUseResult, ...at(0), ...over });
  const wrote = (filePath: string, over: object = {}, type = 'create'): object => result_({ type, filePath }, over);
  const window = (answers: object, over: object = {}): object => result_({ questions: [], answers }, over);
  const typedAt = (text: string, ms = 0): object => ({ type: 'user', origin: { kind: 'human' }, ...at(ms), message: { content: text } });
  const early = { timestamp: iso(SINCE - 1) };

  let n = 0;
  function transcript(records: object[]): string {
    const file = join(root, 'w' + String((n += 1)) + '.jsonl');
    writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n'));
    return file;
  }
  const readWith = (opts: LocalOptions, ...files: object[][]): Promise<HandoffLocal> =>
    handoffLocal(result({ since: SINCE, session: session({ transcripts: files.map(transcript) }) }), { home, temporary: [join(root, 'tmp')], ...opts });
  const read = (...files: object[][]): Promise<HandoffLocal> => readWith({}, ...files);

  it.each<[string, object, string[]]>([
    ['the end of a turn', closing('done'), ['done']],
    ['its line breaks, without keys, escapes and format characters', closing('a\n\x1b[31mb\u200b sk-abc123DEF456ghi'), ['a\nb [hidden]']],
    ['a turn that goes on', closing('x', {}, 'tool_use'), []],
    ['thinking alone', closing('x', { message: { stop_reason: 'end_turn', content: [{ type: 'thinking' }] } }), []],
    ['a subagent', closing('x', { isSidechain: true }), []],
    ['another kind of record', closing('x', { type: 'user' }), []],
    ['the mark deeper in a turn that goes on', closing('x', { quoted: { stop_reason: 'end_turn' } }, 'tool_use'), []],
    ['before the period', closing('x', early), []],
  ])('takes as last said: %s', async (_, record, expected) => {
    expect((await read([record])).said.items.map((s) => s.text)).toEqual(expected);
  });

  it('keeps the newest 100 closing texts, 900 characters each, and counts a copied one once', async () => {
    const many = Array.from({ length: 100 }, (_, i) => closing('t' + String(i), at(i)));
    const long = closing('y'.repeat(901), at(200));
    const { said } = await read([...many, long], [long]);
    expect([said.total, said.items.length]).toEqual([101, 100]);
    expect(said.items[0]).toEqual({ at: AT + 200, text: 'y'.repeat(900), cut: true });
    expect(said.items[1]!.text).toBe('t99');
  });

  const body = 'the pump\n- paint it';
  it.each(['## 7. Pending Tasks:', '7. Pending Tasks:', '7. **Pending Tasks**', '## 8. Pending Tasks', '8. **Pending Tasks:**'])('takes the notes from under %s', async (heading) => {
    const text = 'Summary of Pending Tasks above:\n1. Intent: x\n' + heading + '\n' + body;
    expect((await read([summary(text)])).notes).toEqual({ at: AT, text: body });
  });

  it.each([
    'If you need specific details from before compaction', 'The messages after this summary', 'Of the tools listed above', 'Continue the conversation from where it left off',
  ])('ends the notes before the line "%s"', async (added) => {
    const text = '7. Pending Tasks:\n' + body + '\n' + added + ', read it.\nmore';
    expect((await read([summary([{ type: 'text', text }])])).notes!.text).toBe(body);
  });

  const open = '7. Pending Tasks:\nx';
  it.each([
    ['no such heading', summary('6. All user messages:\n- Pending Tasks')],
    ['nothing under it', summary('7. Pending Tasks:\n')],
    ['a summary of a subagent', summary(open, { isSidechain: true })],
    ['a summary from before the period', summary(open, early)],
    ['another kind of record', summary(open, { type: 'assistant' })],
    ['the mark deeper in a record', summary(open, { isCompactSummary: false, quoted: { isCompactSummary: true } })],
  ])('has no notes with %s', async (_, record) => {
    expect((await read([record])).notes).toBeUndefined();
  });

  it('takes the notes of the newest summary only, and cuts them at a line end', async () => {
    const long = '7. Pending Tasks:\n' + ('z'.repeat(999) + '\n').repeat(4);
    expect((await read([summary(long, at(5))], [summary(open)])).notes).toEqual({ at: AT + 5, text: ['z', 'z', 'z'].map((z) => z.repeat(999)).join('\n'), cut: true });
    expect((await read([summary(open), summary('no heading', at(5))])).notes).toBeUndefined();
  });

  it('gives each page it wrote once, newest first, with its newest time, if it is still there', async () => {
    const [a, b, c, d] = ['a.md', 'b.md', 'c.txt', 'd.md'].map((f) => join(root, f)) as [string, string, string, string];
    for (const file of [a, b, c, d]) writeFileSync(file, '');
    const { pages } = await read([
      wrote(a, at(1)), wrote(b, at(2), 'update'), result_({ filePath: a, oldString: 'x' }, at(3)), wrote(a, at(0)),
      wrote(c), wrote(join(root, 'gone.md')), wrote(b, { ...at(9), isSidechain: true }), wrote(d, early), wrote(b, { ...at(9), type: 'assistant' }),
      result_({ type: 'text', filePath: b }, at(9)), result_({ type: 'create' }),
    ]);
    expect(pages).toEqual({ total: 2, items: [{ at: AT + 3, path: a }, { at: AT + 2, path: b }] });
  });

  it('counts all pages and lists 100', async () => {
    const files = Array.from({ length: 101 }, (_, i) => join(root, 'p' + String(i) + '.md'));
    for (const file of files) writeFileSync(file, '');
    const { pages } = await read(files.map((f, i) => wrote(f, at(i))));
    expect([pages.total, pages.items.length, pages.items[0]!.path]).toEqual([101, 100, files[100]]);
  });

  describe('with a shell command', () => {
    const call = (command: unknown, name = 'Bash'): object => ({ type: 'tool_use', id: 'c1', name, input: { command } });
    const ran = (content: unknown, over: object = {}): object => ({ type: 'assistant', message: { content }, ...at(0), cwd: join(root, 'work'), ...over });
    const came = (ms = 5000, id = 'c1'): object => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] }, ...at(ms), toolUseResult: { stdout: 'x' } });
    // The file that a command wrote, ms after the command started.
    function file(path: string, ms = 2000): string {
      const full = join(root, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, '');
      utimesSync(full, new Date(AT + ms), new Date(AT + ms));
      return full;
    }
    const pathsOf = async (...files: object[][]): Promise<string[]> => (await read(...files)).pages.items.map((p) => p.path);

    it.each<[string, string, (dir: string) => string]>([
      ['a full path', 'a/full.md', (d) => 'echo x > ' + d + '/a/full.md'],
      ['a path from its folder', 'work/docs/near.md', () => 'sed -i s/a/b/ docs/near.md'],
      ['a path in a script', 'work/script.md', () => "python3 - <<'EOF'\nopen('script.md', 'w').write('x')\nEOF"],
      ['a path in brackets', 'work/brackets.md', () => 'a=$(tee brackets.md)'],
      ['~', 'home/tilde.md', () => 'cat > ~/tilde.md'],
      ['$HOME', 'home/env.md', () => 'cat > "$HOME/env.md"'],
      ['a variable of its own', 'b/own.md', (d) => 'cd x; D=' + d + '/b && cat > $D/own.md'],
      ['a variable in quotes and braces', 'b/braces.md', (d) => 'D="' + d + '/b"\ncat > "${D}/braces.md"'],
      ['a variable from home', 'home/c/home.md', () => 'D=~/c; cat > $D/home.md'],
      ['a space in the path', 'work/my page.md', () => 'cat > my\\ page.md'],
      ['letters of other languages', 'work/\u00fcber.md', () => 'cat > \u00fcber.md'],
      ['a folder it goes to', 'd/there.md', (d) => 'cd ' + d + '/d && cat > there.md'],
      ['a folder of a variable, seen from its own', 'e/f/two.md', (d) => 'D=' + d + '; cd "$D/e"; (cd ../e/f; cat > two.md)'],
    ])('gives a page written with %s', async (_, path, command) => {
      const full = file(path);
      expect((await read([ran([call(command(root))]), came()])).pages.items).toEqual([{ at: AT + 2000, path: full }]);
    });

    const page = 'cat > page.md';
    // Made in the test: the folder is not there before.
    it.each<[string, number, () => object[]]>([
      ['that is older than the command', -1100, () => [ran([call(page)]), came()]],
      ['that was changed after it', 6100, () => [ran([call(page)]), came()]],
      ['when the command has no result', 2000, () => [ran([call(page)]), came(5000, 'c2')]],
      ['when a subagent wrote it', 2000, () => [ran([call(page)], { isSidechain: true }), came()]],
      ['when another tool names it', 2000, () => [ran([call(page, 'Other'), { name: 'Bash', input: {} }]), came()]],
      ['when another record names it', 2000, () => [ran([call(page)], { type: 'user' }), came()]],
      ['when the mark stands beside a text', 2000, () => [ran('page.md', { quoted: call(page) }), came()]],
      ['when no time is known', 2000, () => [ran([call(page)], { timestamp: undefined }), came()]],
      ['with a variable that the command does not set', 2000, () => [ran([call('cat > $X/page.md')]), came()]],
    ])('gives none %s', async (_, ms, records) => {
      const full = file('work/page.md', ms);
      expect(await pathsOf(records())).toEqual([]);
      utimesSync(full, new Date(AT + 2000), new Date(AT + 2000));
      expect(await pathsOf([ran([call(page)]), came()])).toEqual([full]);
    });

    it('allows a second between the clocks, before and after', async () => {
      const [before, after] = [file('work/before.md', -900), file('work/after.md', 5900)];
      expect(await pathsOf([ran([call('cat > before.md; cat > after.md')]), came()])).toEqual([after, before]);
    });

    it('gives none from before the period and none in a temporary folder', async () => {
      const old = SINCE - AT - 500;
      file('work/old.md', old + 200);
      file('tmp/scratch.md');
      const records = [ran([call('cat > old.md')], at(old)), came(old + 1000), ran([call('cat > ../tmp/scratch.md')]), came()];
      expect(await pathsOf(records)).toEqual([]);
    });

    const second = (command: string): object[] => [ran([{ ...call(command), id: 'c2' }], at(8000)), came(9500, 'c2')];
    it.each([['first', 2000], ['second', 9000]])('gives a page once that a tool and two commands name, with the time of the %s command', async (_, ms) => {
      const both = file('work/both.md', ms);
      const records = [wrote(both, at(1)), ran([call('cat >> both.md')]), came(), ...second('cat both.md')];
      expect((await read(records, records)).pages).toEqual({ total: 1, items: [{ at: AT + ms, path: both }] });
    });

    it('looks for commands in the newest bytes only, of all transcripts together', async () => {
      const [older, newer] = [file('work/older.md'), file('work/newer.md', 9000)];
      const [first, last] = [[ran([call('cat > older.md')]), came()], second('cat > newer.md')];
      const size = last.map((r) => JSON.stringify(r)).join('\n').length;
      expect((await readWith({ shellBytes: size + 40 }, [...first, ...last])).pages.items.map((p) => p.path)).toEqual([newer]);
      expect((await readWith({ shellBytes: size + 40 }, last, first)).pages.items.map((p) => p.path)).toEqual([newer]);
      expect(await pathsOf([...first, ...last])).toEqual([newer, older]);
    });
  });

  it('takes the answers of a question window as typed words, also two alike, and a copy once', async () => {
    const asked = window({ 'Which\ncolour?': 'blue', 'Which size?': 'blue', 'None?': '', 'Odd?': 3 });
    const { typed } = await read([asked, window({ 'Late?': 'no' }, early), window({ 'Sub?': 'no' }, { isSidechain: true }), typedAt('blue')], [asked]);
    expect(typed!.items.map((t) => [t.text, t.re, t.picked])).toEqual([['blue', undefined, undefined], ['blue', 'Which colour?', true], ['blue', 'Which size?', true]]);
  });

  it.each<[string, object[], Array<string | undefined>]>([
    ['the question before it', [closing('Done. Paint it blue?'), typedAt('yes', 1)], ['Paint it blue?']],
    ['one from before the period', [closing('Paint it?', early), typedAt('yes', 1)], ['Paint it?']],
    ['the newest text with a question', [closing('Old?'), closing('Done.'), typedAt('yes', 1)], [undefined]],
    ['past what does not count', [closing('Mine?'), closing('Sub?', { isSidechain: true }), closing('x', {}, 'tool_use'), result_({ a: { stop_reason: 'end_turn' } }), typedAt('yes', 1)], ['Mine?']],
    ['no closing text above', [typedAt('yes'), closing('Later?', at(1)), result_({})], [undefined]],
    ['a long reply', [closing('Paint it?'), typedAt('y'.repeat(60), 1)], [undefined]],
    ['a reply of 59 characters', [closing('Paint it?'), typedAt('y'.repeat(59), 1)], ['Paint it?']],
    ['a second reply to one text', [closing('Paint it?'), typedAt('yes', 1), typedAt('and red', 2)], [undefined, 'Paint it?']],
    ['a first reply from before the period', [closing('Paint it?', early), { ...typedAt('yes'), ...early }, typedAt('and red', 2)], [undefined]],
  ])('gives a short reply %s', async (_, records, res) => {
    expect((await read(records)).typed!.items.map((t) => t.re)).toEqual(res);
  });

  it('reads a transcript in pieces, back to the first with a closing text and no time of the period', async () => {
    const file = [typedAt('above'), ...Array.from({ length: 5 }, () => closing('Old?', early)), typedAt('new', 1)];
    expect((await readWith({ pieceBytes: 400 }, file)).typed!.items.map((t) => t.text)).toEqual(['new']);
  });

  it('finds in pieces of any size what it finds in the whole', async () => {
    // Its own time stands far behind its closing text and an older time.
    const late = { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Later?' }] }, snapshot: early, pad: 'x'.repeat(200), ...at(3) };
    const silent = closing('', { ...early, message: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'no' }] } });
    const records = [closing('Paint it?', early), result_({}, early), silent, result_({}, early), typedAt('yes', 1), closing('Done.', { ...at(1), snapshot: early }), typedAt('go on', 2), late];
    const whole = await read(records);
    expect(whole.typed!.items.map((t) => t.re)).toEqual([undefined, 'Paint it?']);
    for (let pieceBytes = 1; pieceBytes < JSON.stringify(records).length; pieceBytes += 9) expect(await readWith({ pieceBytes }, records)).toEqual(whole);
  });

  it('keeps the question of a queued reply that is noted again', async () => {
    const queued = { type: 'attachment', ...at(1), attachment: { type: 'queued_command', prompt: 'yes', origin: { kind: 'human' } } };
    const { typed } = await read([closing('Paint it?'), queued, typedAt('yes', 30_000)]);
    expect([typed!.total, typed!.items[0]!.re]).toEqual([1, 'Paint it?']);
  });
});

const look = (folder: string, opts: LocalOptions = {}, files: string[] = []): Promise<HandoffLocal> =>
  handoffLocal(result({ since: SINCE, session: session({ cwd: folder, client: null }), files }), { home, now: AT, ...opts });
// With limits that git on a busy computer does not reach.
const stand = (folder: string, opts: LocalOptions = {}, files: string[] = []): Promise<HandoffLocal> => look(folder, { repoMs: 60_000, runMs: 60_000, ...opts }, files);

// A folder with a git that runs a line of shell first.
function gitAfter(name: string, line: string): string {
  const bin = join(root, name);
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
${line}
PATH='${process.env.PATH}' exec git "$@"
`, { mode: 0o755 });
  return bin;
}

describe('git', () => {
  let work = '';
  let got: HandoffLocal;
  const when = (hours: number): string => iso(AT - hours * 3_600_000);

  beforeAll(async () => {
    work = join(home, 'rocket');
    newRepo(work, 'git@github.com:ada/rocket.git');
    writeFileSync(join(work, '.gitignore'), 'libs\n.hidden\nnode_modules\nempty\nold\nlink\nside\n');
    for (let i = 1; i <= 5; i += 1) commit(work, 'main ' + String(i), [], when(20 - i));
    commit(work, 'main 6 sk-abc123DEF456ghi', [], when(14));
    git(work, ['worktree', 'add', '-q', '-b', 'side', join(work, 'side')]);
    commit(join(work, 'side'), '# ```\u200b\x1b[31m sk-abc123DEF456ghi', [], when(2));
    commit(join(work, 'side'), 'side 2', [], when(1));
    git(work, ['worktree', 'add', '-q', '-b', 'deleted', join(root, 'deleted')]);
    rmSync(join(root, 'deleted'), { recursive: true });
    const repo = (path: string, hours: number | null): void => {
      newRepo(join(work, path));
      if (hours !== null) commit(join(work, path), path, [], when(hours));
    };
    repo('libs/deep', 3);
    repo('.hidden/c', 1);
    repo('node_modules/d', 1);
    repo('empty', null);
    repo('old', 100);
    newRepo(join(root, 'outside'));
    commit(join(root, 'outside'), 'outside', [], when(1));
    symlinkSync(join(root, 'outside'), join(work, 'link'));
    writeFileSync(join(work, 'libs/deep/moved'), 'long enough to be found again');
    git(join(work, 'libs/deep'), ['add', 'moved']);
    git(join(work, 'libs/deep'), ['commit', '-q', '-m', 'deep file'], '', { GIT_COMMITTER_DATE: when(3) });
    git(join(work, 'libs/deep'), ['mv', 'moved', 'renamed']);
    for (let i = 10; i < 22; i += 1) writeFileSync(join(work, 'n' + String(i)), '');
    got = await stand(work, {}, ['n10', 'renamed', 'libs/deep/renamed', '~/rocket/n11', join(work, 'n12'), 'n10', 'missing', '/etc/hosts', '../../outside']);
  });

  it('shows the worktrees newest first, five commits of the first of a repository and one of a further one', () => {
    expect(got.trees.map((t) => [t.repo, t.branch, t.commits.map((c) => c.title)])).toEqual([
      ['ada/rocket', 'side', ['side 2', '# ``` [hidden]', 'main 6 [hidden]', 'main 5', 'main 4']],
      ['deep', 'main', ['deep file', 'libs/deep']],
      ['ada/rocket', 'main', ['main 6 [hidden]']],
    ]);
    expect(got.trees[0]!.commits[0]!.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('names ten of the uncommitted files, the new name of a moved one', () => {
    expect(got.trees[2]!.files).toMatchObject({ total: 12, items: expect.arrayContaining(['n10']) });
    expect(got.trees[2]!.files!.items).toHaveLength(10);
    expect(got.trees[1]!.files).toEqual({ total: 1, items: ['renamed'] });
  });

  it('counts the repositories without a commit, and none that are hidden, in node_modules or linked', () => {
    expect([got.quiet, got.unread]).toEqual([2, []]);
    expect(JSON.stringify(got.trees)).not.toMatch(/hidden\/c|node_modules|outside/);
  });

  it('counts the named files that are there, and looks nowhere else', () => {
    expect(got.files).toEqual({ total: 5, items: ['n10', 'renamed', 'libs/deep/renamed', '~/rocket/n11', join(work, 'n12')] });
  });

  it('changes nothing', () => {
    expect(git(join(work, 'libs/deep'), ['status', '--porcelain'])).toBe('R  moved -> renamed');
    expect(existsSync(join(work, '.git', 'FETCH_HEAD'))).toBe(false);
  });

  it('runs no program a repository names for git status', async () => {
    const marker = join(root, 'ran');
    writeFileSync(join(root, 'monitor'), '#!/bin/sh\n: > ' + marker + '\n', { mode: 0o755 });
    git(join(work, 'libs/deep'), ['config', 'core.fsmonitor', join(root, 'monitor')]);
    expect((await stand(join(work, 'libs/deep'))).trees[0]!.files!.total).toBe(1);
    expect(existsSync(marker)).toBe(false);
  });

  it('only reads: no other git command, and the index stays as it is', async () => {
    const repo = join(work, 'libs/deep');
    const asked = join(root, 'asked');
    const noting = gitAfter('noting', `echo "$*" >> '${asked}'`);
    // A file with a new time makes a plain git status write the index.
    utimesSync(join(repo, 'renamed'), new Date(AT), new Date(AT));
    const before = readFileSync(join(repo, '.git', 'index'));
    await stand(repo, { env: { ...process.env, PATH: noting } });
    expect(readFileSync(join(repo, '.git', 'index'))).toEqual(before);
    const commands = readFileSync(asked, 'utf8').trim().split('\n').map((l) => / (rev-parse|config --get|worktree list|log|status) /.exec(l)?.[1] ?? l);
    expect([...new Set(commands)].sort()).toEqual(['config --get', 'log', 'rev-parse', 'status', 'worktree list']);
  });

  it('has answered before a transcript is read', async () => {
    const file = join(root, 'late.jsonl');
    writeFileSync(file, '');
    const typed = { type: 'user', origin: { kind: 'human' }, timestamp: iso(AT), message: { content: 'written by the last command' } };
    const late = gitAfter('late', `case "$*" in *' status '*) echo '${JSON.stringify(typed)}' >> '${file}';; esac`);
    const r = result({ since: SINCE, session: session({ cwd: join(work, 'libs/deep'), transcripts: [file] }) });
    const page = await handoffLocal(r, { home, now: AT, repoMs: 60_000, runMs: 60_000, env: { ...process.env, PATH: late } });
    expect(page.typed!.items.map((i) => i.text)).toEqual(['written by the last command']);
  });

  it('leaves out a commit after now', async () => {
    expect((await stand(join(work, 'libs/deep'), { now: AT - 4 * 3_600_000 })).trees).toEqual([]);
  });

  it('finds the repository a folder is in, and shows eight files', async () => {
    mkdirSync(join(work, 'sub'));
    const inside = await stand(join(work, 'sub'), {}, Array.from({ length: 9 }, (_, i) => 'n1' + String(i)));
    expect(inside.trees.map((t) => t.branch)).toEqual(['side', 'main']);
    expect([inside.files.total, inside.files.items.length]).toEqual([9, 8]);
  });

  it.each([['the home folder', () => home], ['a folder that holds it', () => root], ['the root', () => '/']])('looks at nothing below %s', async (_, folder) => {
    const got2 = await stand(folder());
    expect([got2.trees, got2.quiet]).toEqual([[], 0]);
  });

  it('counts the files of a thread, which has no folder to be relative to', async () => {
    const files = [join(work, 'n10'), '~/rocket/n11', 'n12'];
    const thread = result({ what: 'thread', session: undefined as never, files });
    expect((await handoffLocal(thread, { home })).files).toEqual({ total: 2, items: files.slice(0, 2) });
  });

  it('works with the settings of the process', async () => {
    vi.stubEnv('HOME', home);
    // So that the real limits cannot end git on a busy computer.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const got2 = await handoffLocal(result({ since: SINCE, session: session({ cwd: join(work, 'libs/deep') }) }), { env: process.env });
    const plain = await handoffLocal(result({ since: SINCE, session: session({ cwd: join(work, 'libs/deep') }) }));
    expect(plain.unread).toEqual([]);
    expect(got2.quiet).toBe(plain.quiet);
  });
});

describe('git limits', () => {
  let bin = '';
  let many = '';
  let env: NodeJS.ProcessEnv;
  // All in shell, so that it starts at once: where HANG says it waits until the test says go, else it is real git.
  beforeAll(() => {
    bin = join(root, 'bin');
    mkdirSync(bin);
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh
case "$*" in *$HANG*) : > "$FLAGS/$$"; while [ ! -e "$FLAGS/go" ]; do /bin/sleep 0.02; done;; esac
exec '${real}' "$@"
`, { mode: 0o755 });
    many = join(home, 'many');
    newRepo(join(many, 'r0'));
    commit(join(many, 'r0'), 'one', [], iso(AT - 1000));
    for (let i = 1; i < 10; i += 1) cpSync(join(many, 'r0'), join(many, 'r' + String(i)), { recursive: true });
    env = { ...process.env, PATH: bin };
  });

  async function hanging(folder: string, at: string, processes: number, ms: number): Promise<HandoffLocal> {
    const flags = mkdtempSync(join(root, 'flags-'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = look(folder, { env: { ...env, HANG: at, FLAGS: flags } });
    await runOut(() => readdirSync(flags).length >= processes, ms);
    expect(readdirSync(flags)).toHaveLength(processes);
    // A git that no limit ended goes on now and answers, which the page would show.
    writeFileSync(join(flags, 'go'), '');
    const got = await asked;
    // What was not reached in time is not started later.
    expect(readdirSync(flags)).toHaveLength(processes + 1);
    return got;
  }

  it('gives a repository 2 s and names it, and keeps what it has', async () => {
    const got = await hanging(join(many, 'r0'), 'status', 1, 2000);
    expect(got.unread).toEqual(['r0']);
    expect(got.trees).toHaveLength(1);
    expect(got.trees[0]!.files).toBeUndefined();
  });

  it('runs eight at once and names all it did not read or reach when 5 s are over', async () => {
    const got = await hanging(many, 'many/r[0-9]*rev-parse', 8, 5000);
    expect(got.unread).toEqual(Array.from({ length: 10 }, (_, i) => 'r' + String(i)));
    expect(got.trees).toEqual([]);
  });

  it('asks git log twice for a repository, however many worktrees it has', async () => {
    const folder = join(home, 'trees', 'main');
    newRepo(folder);
    commit(folder, 'one', [], iso(AT - 1000));
    for (let i = 1; i < 5; i += 1) git(folder, ['worktree', 'add', '-q', '-b', 'w' + String(i), join(home, 'trees', 'w' + String(i))]);
    const log = join(root, 'logs');
    const counted = gitAfter('counted', `case " $* " in *" log "*) echo log >> '${log}';; esac`);
    git(folder, ['worktree', 'add', '-q', '--detach', join(home, 'trees', 'loose')]);
    const got = await stand(folder, { env: { ...env, PATH: counted } });
    expect(got.trees.map((t) => t.commits.map((c) => c.title))).toEqual(Array(6).fill(['one']));
    expect(got.trees.filter((t) => t.branch === null)).toHaveLength(1);
    expect(readFileSync(log, 'utf8')).toBe('log\nlog\n');
  });

  it('shows files of the eight newest worktrees only', async () => {
    const got = await stand(many);
    expect(got.trees.filter((t) => t.files !== undefined)).toHaveLength(8);
  });

  it('looks at 2,000 entries at most', async () => {
    const wide = join(home, 'wide');
    for (let i = 0; i < 2000; i += 1) mkdirSync(join(wide, 'd' + String(i)), { recursive: true });
    cpSync(join(many, 'r0'), join(wide, 'd0', 'late'), { recursive: true });
    expect((await stand(wide)).trees).toEqual([]);
  });

  it('passes over a folder that cannot be listed', async () => {
    const locked = join(home, 'locked');
    mkdirSync(join(locked, 'no'), { recursive: true, mode: 0o700 });
    execFileSync('/bin/chmod', ['000', join(locked, 'no')]);
    expect((await stand(locked)).trees).toEqual([]);
    execFileSync('/bin/chmod', ['700', join(locked, 'no')]);
  });
});
