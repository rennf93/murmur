import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OWNER_REPO, ask, tell } from '../src/entire-api.js';
import type { Answer } from '../src/entire-api.js';
import { fakeService, signedIn, signedOut } from './fixtures/entire-service.js';
import type { Reply } from './fixtures/entire-service.js';
import { runOut } from './fixtures/tools.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mea-')));
let n = 0;
let entire: ReturnType<typeof fakeService>;
let set: { env: NodeJS.ProcessEnv; dirs: string[] };
beforeEach(() => {
  const bin = join(root, String(n += 1));
  mkdirSync(bin);
  entire = fakeService(bin);
  set = { env: { PATH: bin, HOME: root }, dirs: [] };
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PATH = '/api/v1/trails/gh/ada/harbor/7';

describe('the name of a repository', () => {
  it.each([['ada/harbor', true], ['ada/.github', true], ['ada/..', false], ['ada/.', false], ['../x', false], ['.ada/x', false], ['ada/x/y', false], ['ada/', false], ['ada/a b', false]])(
    'is never a path: %s, %s', (name, ok) => {
      expect(OWNER_REPO.test(name)).toBe(ok);
    });
});

describe('a question to Entire', () => {
  it('goes to the region of the repository, without a shell and without an update', async () => {
    entire.answer({ [PATH]: { out: { number: 7 } } });
    expect(await ask(PATH, { region: 'us' }, set)).toEqual({ ok: true, value: { number: 7 } });
    const [call] = entire.calls();
    expect(call!.args).toEqual(['api', '--jurisdiction', 'us', PATH]);
    expect([call!.env.ENTIRE_NO_AUTO_UPDATE, call!.input]).toEqual(['1', '']);
  });

  it.each(['', '--to', 'US', 'us eu'])('goes home where the region is %j', async (region) => {
    entire.answer({ '/api/v1/me/sessions': { out: [] } });
    await ask('/api/v1/me/sessions', { region }, set);
    expect(entire.calls()[0]!.args).toEqual(['api', '--to', 'cell', '/api/v1/me/sessions']);
  });

  it('carries a body as it is, and never on the command line', async () => {
    const text = 'say "no"\n@/etc/passwd\ntrue 7 $(id) `id`';
    entire.answer({ ['POST ' + PATH]: { out: {} } });
    await ask(PATH, { region: 'us', method: 'POST', body: { event: 'request_changes', body: text } }, set);
    const [call] = entire.calls();
    expect(call!.args).toEqual(['api', '--jurisdiction', 'us', '-X', 'POST', '--input', '-', PATH]);
    expect(JSON.parse(call!.input)).toEqual({ event: 'request_changes', body: text });
  });

  it('may have no body', async () => {
    entire.answer({ ['DELETE ' + PATH]: { out: {} } });
    await ask(PATH, { region: 'us', method: 'DELETE' }, set);
    expect(entire.calls()[0]!.args).toEqual(['api', '--jurisdiction', 'us', '-X', 'DELETE', PATH]);
  });

  it.each<['DELETE' | 'PATCH', string, object]>([
    ['DELETE', '', { ok: true }], ['DELETE', ' \n', { ok: true }], ['DELETE', 'gone', { ok: false, unsure: true }], ['PATCH', '', { ok: false, unsure: true }],
  ])('takes an empty answer for done only to a %s: %j', async (method, out, expected) => {
    entire.answer({ [method + ' ' + PATH]: { out } });
    expect(await ask(PATH, { region: 'us', method }, set)).toMatchObject(expected);
  });
});

describe('when it does not work', () => {
  const refused = (body: object): Reply => ({ code: 1, out: body });
  it.each<[string, Reply, Reply, Partial<Answer<unknown> & { ok: false }>]>([
    ['nobody is signed in', { code: 1, err: "not logged in (run 'entire login' first): not logged in\n" }, signedOut, { why: 'signed-out' }],
    ['the login has run out', refused({ status: 401, detail: 'token expired' }), signedOut, { why: 'signed-out' }],
    ['this account may not', refused({ status: 403, code: 'forbidden', detail: 'no read access to repo' }), signedIn, { why: 'refused', status: 403, code: 'forbidden', text: 'no read access to repo' }],
    ['a 401 of somebody signed in', refused({ status: 401, detail: 'not for this account' }), signedIn, { why: 'refused', status: 401, text: 'not for this account' }],
    ['the branch moved', refused({ status: 409, code: 'merge_head_mismatch', detail: 'head moved' }), signedIn, { why: 'refused', status: 409, code: 'merge_head_mismatch' }],
    ['an older answer', refused({ error: 'Exactly one projectId is required' }), signedIn, { why: 'refused', text: 'Exactly one projectId is required' }],
    ['the service broke', refused({ status: 503, detail: 'try later' }), signedIn, { why: 'refused', status: 503, unsure: true }],
    ['no network', { code: 1, err: 'dial tcp: no such host\nmore' }, signedIn, { why: 'refused', text: 'dial tcp: no such host', unsure: true }],
    ['no word at all', { code: 3 }, { code: 1, err: 'x' }, { why: 'refused', text: 'ended with code 3', unsure: true }],
    ['rubbish', { out: '<html>' }, signedIn, { why: 'unknown', unsure: true }],
  ])('%s', async (_, reply, login, expected) => {
    entire.answer({ [PATH]: reply, 'auth status --json': login });
    const got = await ask(PATH, { region: 'us' }, set);
    expect(got).toMatchObject({ ok: false, ...expected });
    expect('unsure' in got).toBe('unsure' in expected);
  });

  it('asks about the login only where that can be the reason', async () => {
    entire.answer({ [PATH]: refused({ status: 403, detail: 'no' }) });
    await ask(PATH, {}, set);
    expect(entire.asked()).toEqual([PATH]);
  });

  it('is not on this computer', async () => {
    expect(await tell(['project', 'list', '--json'], { env: { PATH: '', HOME: root }, dirs: [] })).toEqual({ ok: false, why: 'missing', text: 'entire was not found on this computer' });
  });

  it('is slow, and is ended then', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    entire.answer({ [PATH]: { hang: true } });
    const got = ask(PATH, {}, set);
    await runOut(() => entire.calls().length > 0, 10_000);
    expect(await got).toEqual({ ok: false, why: 'slow', text: 'Entire did not answer in 10 s', unsure: true });
  });

  it('is stopped while it asks about the login', async () => {
    const stop = new AbortController();
    entire.answer({ [PATH]: { code: 1, err: 'dial tcp: timeout' }, 'auth status --json': { hang: true } });
    const got = ask(PATH, {}, { ...set, signal: stop.signal });
    while (entire.calls().length < 2) await new Promise((go) => setImmediate(go));
    stop.abort();
    expect(await got).toMatchObject({ why: 'refused', text: 'dial tcp: timeout' });
  });

  it('is stopped with the dashboard', async () => {
    expect(await ask(PATH, {}, { ...set, signal: AbortSignal.abort() })).toMatchObject({ ok: false, why: 'unknown', text: 'Entire stopped' });
  });

  it('shows no key that Entire said back', async () => {
    entire.answer({ [PATH]: refused({ status: 400, detail: 'bad token ghp_' + 'a1B2'.repeat(9) }) });
    expect((await ask(PATH, {}, set) as { text: string }).text).toBe('bad token [hidden]');
  });
});
