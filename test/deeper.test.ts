import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { goDeeper } from '../src/deeper.js';
import type { Deeper } from '../src/protocol.js';
import { fakeTool, fromChild, newRepo, runOut, textOf } from './fixtures/tools.js';

const root = mkdtempSync(join(tmpdir(), 'md-'));
const folder = join(root, 'work');
const repo = join(folder, 'one');
const BOTH: Deeper = { brain: true, online: true };
let count = 0;

beforeAll(() => {
  newRepo(repo, 'git@example.com:acme/rocket.git');
  // Without an origin there is no owner/name to give.
  newRepo(join(folder, 'two'));
});
afterEach(() => vi.useRealTimers());
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A fake entire that answers the two commands with these scripts. Its limits are long: on a busy computer the real ones would end it.
function entire(brain: string, online = `say({ results: [] })`) {
  const bin = join(root, 'bin' + String((count += 1)));
  mkdirSync(bin);
  const fake = fakeTool(bin, 'entire', `if (args[0] === 'brain') { ${brain} } else { ${online} }`);
  return { bin, calls: () => fake.calls(), set: { env: { PATH: bin + ':' + process.env.PATH! }, dirs: [], brainMs: 30_000, onlineMs: 30_000 } };
}

const json = (v: unknown): string => `say(${JSON.stringify(v)})`;
const fact = { source: 'fact', id: 'fact:abc', heading: 'Tokens rotate daily', text: 'the rotation runs at noon', score: 1, created_at: '2026-11-02T10:00:00Z' };
const found = { type: 'commit', id: 'a'.repeat(40), repo: 'acme/rocket', date: '2026-10-01', title: 'Rotate\nthe\x1b[31m tokens ' + 'long '.repeat(60) };

describe('the deeper search', () => {
  it('asks Brain and then Entire online, one line a result', async () => {
    const tool = entire(json({ results: [fact] }), json({ results: [found, {}, null, { type: 'pr' }] }));
    const got = await goDeeper('--help', BOTH, { both: false, cwd: repo }, tool.set);
    expect(got.notes).toEqual([]);
    expect(got.lines[0]).toBe('Brain | fact | fact:abc | 2026-11-02 | the rotation runs at noon');
    expect(got.lines[1]).toMatch(/^Entire \| commit \| aaaaaaaaaa \| acme\/rocket \| 2026-10-01 \| Rotate the tokens long/);
    expect(got.lines[1]).toHaveLength(200);
    expect(got.lines.slice(2)).toEqual(['Entire | pr']);
    expect(tool.calls().map((c) => c.args)).toEqual([
      ['brain', 'query', '--json', '--limit', '3', '--', '--help'],
      ['search', '--json', '--compact', '--limit', '5', '--types', 'commits,sessions,checkpoints,prs', '--', '--help'],
    ]);
  });

  it.each([
    ['stays on this computer when Brain holds every word', false, 'rotation TOKENS noon', ['brain']],
    ['goes online when a word is missing', false, 'tokens expiry', ['brain', 'search']],
    ['goes online anyway when both are asked for', true, 'tokens', ['brain', 'search']],
    ['takes a question without words as held', false, '??', ['brain']],
  ])('%s', async (_, both, question, commands) => {
    const tool = entire(json({ results: [fact] }));
    await goDeeper(question, BOTH, { both, cwd: repo }, tool.set);
    expect(tool.calls().map((c) => c.args[0]).sort()).toEqual(commands);
  });

  it.each([
    ['both off', { brain: false, online: false }, []],
    ['online off', { brain: true, online: false }, ['brain']],
    ['Brain off', { brain: false, online: true }, ['search']],
  ])('starts no process for a switch that is off: %s', async (_, places, commands) => {
    const tool = entire(json({ results: [] }));
    expect(await goDeeper('q', places, { both: true, cwd: repo }, tool.set)).toEqual({ lines: [], notes: [] });
    expect(tool.calls().map((c) => c.args[0])).toEqual(commands);
  });

  it.each([
    ['of the folder, when it is no repository', folder, undefined, ['--repo', 'acme/rocket']],
    ['the dashboard gives', root, ['acme/a', 'acme/b'], ['--repo', 'acme/a', '--repo', 'acme/b']],
  ])('names the repositories %s', async (_, cwd, repos, flags) => {
    const tool = entire('');
    await goDeeper('q', { brain: false, online: true }, { both: true, cwd, ...(repos ? { repos } : {}) }, tool.set);
    expect(tool.calls()[0]!.args.slice(7, -2)).toEqual(flags);
  });

  it.each([
    ['a session', '0f8fad5b-d9cb-469f-a165-70867728950e'],
    ['a conversation', 'conversation:0123456789abcdef0123456789abcdef'],
  ])('keeps the id of %s and a long name whole', async (_, id) => {
    const heading = 'feature/invoice-export-2026-rounding-of-the-last-day';
    const tool = entire(json({ results: [{ source: 'history', id, heading }] }));
    const got = await goDeeper('q', { brain: true, online: false }, { both: true, cwd: repo }, tool.set);
    expect(got.lines).toEqual(['Brain | history | ' + id + ' | ' + heading]);
  });

  // A stand-in for git that is put before the real one.
  function slowGit(bin: string, script: string): void {
    writeFileSync(join(bin, 'git'), '#!/bin/sh\n' + script + '\n');
    chmodSync(join(bin, 'git'), 0o755);
  }

  it('gives the search only what looking for repositories left of the limit', async () => {
    const tool = entire('', `setTimeout(() => say({ results: [] }), 400);`);
    slowGit(tool.bin, 'case "$*" in *rev-parse*) /bin/sleep 0.4; echo /x/.git; echo /x;; *) exit 1;; esac');
    const got = await goDeeper('q', { brain: false, online: true }, { both: true, cwd: repo }, { ...tool.set, onlineMs: 700 });
    expect(got.notes).toEqual(['Entire: did not answer in 0.7 s']);
  });

  it('starts no search when looking for repositories used up the limit', async () => {
    const tool = entire('');
    slowGit(tool.bin, 'exec /bin/sleep 30');
    const got = await goDeeper('q', { brain: false, online: true }, { both: true, cwd: repo }, { ...tool.set, onlineMs: 100 });
    expect(got.notes).toEqual(['Entire: did not answer in 0.1 s']);
    expect(tool.calls()).toEqual([]);
  });

  it.each([
    ['a memory its text', { source: 'memory', id: 'm1', heading: 'Why', text: 'the rotation runs at noon' }, 'the rotation runs at noon'],
    ['a document its heading and excerpt', { source: 'document', id: 'd1', heading: 'invariant', excerpt: 'one run at a time' }, 'invariant: one run at a time'],
  ])('shows of %s', async (_what, result, title) => {
    const tool = entire(json({ results: [result] }));
    const got = await goDeeper('q', { brain: true, online: false }, { both: true, cwd: repo }, tool.set);
    expect(got.lines).toEqual(['Brain | ' + result.source + ' | ' + result.id + ' | ' + title]);
  });

  it('asks Brain in each folder it is given, once a line, and says when it is given none', async () => {
    const tool = entire(json({ results: [fact] }));
    const places = { brain: true, online: false };
    const got = await goDeeper('q', places, { both: true, cwd: root, brainDirs: [repo, root] }, tool.set);
    expect(got.lines).toHaveLength(1);
    expect(tool.calls().map((c) => c.cwd.split('/').at(-1)).sort()).toEqual([repo, root].map((d) => d.split('/').at(-1)).sort());
    expect(await goDeeper('q', places, { both: true, cwd: root, brainDirs: [] }, tool.set)).toEqual({ lines: [], notes: ['Brain: no repository of these commits is on this computer'] });
  });

  it.each([
    ['a key', 'sk-' + 'invented0invented0invented0'],
    ['a password in an address', 'Zebra!9quartz'],
  ])('keeps %s in a title out of the line', async (_, secret) => {
    const heading = 'set it to ' + (secret.startsWith('sk-') ? secret : 'postgres://app:' + secret + '@db.example');
    const tool = entire(json({ results: [{ ...fact, text: heading }] }));
    const got = await goDeeper('tokens', { brain: true, online: false }, { both: false, cwd: repo }, tool.set);
    expect(got.lines[0]).toContain('[hidden]');
    expect(got.lines[0]).not.toContain(secret);
  });

  it('says nothing where there is no Brain', async () => {
    const tool = entire(json({ query: 'q', blind_spot: 'no brain here' }));
    expect(await goDeeper('q', BOTH, { both: true, cwd: repo }, tool.set)).toEqual({ lines: [], notes: [] });
  });

  it.each([
    ['its own words', `process.stderr.write('Error: not logged in\\nmore'); process.exit(1)`, 'Entire: not logged in'],
    ['a silent end', `process.exit(2)`, 'Entire: ended with code 2'],
    ['no JSON', `say('<html>')`, 'Entire: gave an answer that cannot be read'],
    ['no results', `say({ total: 0 })`, 'Entire: gave an answer that cannot be read'],
    ['too long an answer', `say('x'.repeat(1.1 * 1024 * 1024))`, 'Entire: answered more than 1 MB'],
    ['a key', `process.stderr.write('refused sk-ant-REDACTED'); process.exit(1)`, 'Entire: refused [hidden]'],
  ])('makes one note of a failure with %s', async (_, online, note) => {
    const tool = entire(json({ results: [] }), online);
    // On a busy computer the real limits would end the stand-ins.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const got = await goDeeper('q', BOTH, { both: true, cwd: repo }, tool.set);
    vi.useRealTimers();
    expect(got).toEqual({ lines: [], notes: [note] });
  });

  it('gives up on a hanging entire and ends its children', async () => {
    const tool = entire(`const c = require('child_process').spawn('/bin/sleep', ['30'], { stdio: 'inherit' }); fs.writeFileSync(__dirname + '/pid', String(c.pid)); setInterval(() => {}, 1000);`, "fs.writeFileSync(__dirname + '/up', 'x'); setInterval(() => {}, 1000);");
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Without limits of its own: the real ones end it.
    const asked = goDeeper('q', BOTH, { both: true, cwd: repo }, { env: tool.set.env, dirs: [] });
    await runOut(() => textOf(join(tool.bin, 'pid')) !== '' && textOf(join(tool.bin, 'up')) !== '', 6000);
    expect((await asked).notes).toEqual(['Brain: did not answer in 2 s', 'Entire: did not answer in 6 s']);
    const pid = Number(textOf(join(tool.bin, 'pid')));
    await fromChild(() => expect(() => process.kill(pid, 0)).toThrow());
  });

  it('names a missing entire', async () => {
    const got = await goDeeper('q', BOTH, { both: true, cwd: repo }, { env: { PATH: '' }, dirs: [] });
    expect(got.notes).toEqual(['Brain: entire was not found on this computer', 'Entire: entire was not found on this computer']);
  });

  it('works with the settings of the process', async () => {
    const tool = entire('', json({ results: [] }));
    vi.stubEnv('PATH', tool.bin + ':' + process.env.PATH!);
    const got = await goDeeper('q', { brain: false, online: true }, { both: true, cwd: repo }, { onlineMs: 30_000 });
    vi.unstubAllEnvs();
    expect(got).toEqual({ lines: [], notes: [] });
  });
});
