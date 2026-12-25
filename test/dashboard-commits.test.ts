// The commits of a thread, a session or a hash: what is asked, when, and how text from outside is shown.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser } from './fixtures/dom.js';

const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;

interface Commits { commitsFold: (query: object) => Fake[]; openCommit: (c: object) => void; rows: (list: object[]) => Fake }

const SHA = 'a'.repeat(40);
const commit = (more: object = {}): Record<string, unknown> => ({
  repo: 'studio/shop-api', sha: SHA, title: 'Limit requests', at: 0, branch: 'main', files: ['src/limits.ts'], filesTotal: 1, checkpoint: 'cp1', github: true,
  sessions: ['ann'], threads: [{ threadId: 4, label: 'Limits', named: true }], verdicts: [], earlier: 0, fresh: 1200, cached: null, ...more,
});
const ON = { here: true, on: true, provider: 'claude', model: 'haiku' };

/** commits.js over a fake page. `answer` is what a request gets, by address. */
async function commits(answer: (url: string) => unknown = () => ({ on: true, commits: [] })) {
  vi.resetModules();
  const body = fakeBrowser();
  const asked: Array<{ url: string; body?: unknown }> = [];
  vi.stubGlobal('fetch', async (url: string, o?: { body?: string }) => {
    asked.push({ url: url.slice(url.indexOf('api/')), ...(o?.body ? { body: JSON.parse(o.body) as unknown } : {}) });
    const got = await answer(url);
    return got instanceof Error ? { ok: false, status: 409, json: async () => ({ error: { message: got.message } }) }
      : { ok: true, status: 200, json: async () => got };
  });
  const shown = { title: '', box: null as Fake | null };
  vi.doMock(new URL('../dashboard/new-group.js', import.meta.url).pathname, () => ({
    win: (title: string, parts: Fake[]) => { Object.assign(shown, { title, box: parts[0] }); body.append(parts[0]!); },
  }));
  const it_ = await load<Commits>('commits.js');
  const press = (box: Fake, key: string): void => { box.querySelector('[data-k="' + key + '"]')!.click(); };
  /** The window of this commit, once its answer is in. */
  const opened = async (): Promise<Fake> => {
    it_.openCommit(commit());
    await vi.waitFor(() => expect(shown.box!.textContent).not.toBe('Loading'), { interval: 1 });
    return shown.box!;
  };
  return { ...it_, body, asked, shown, press, opened };
}
const detail = (more: object, view: object = ON) => (url: string): unknown => (url.includes('api/assistant') ? view : commit(more));

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('the commits of a thread or a session', () => {
  it('are asked for only once the list is opened, and counted there', async () => {
    const got = await commits(() => ({ on: true, commits: [commit()] }));
    got.body.append(...got.commitsFold({ thread: 4 }));
    expect(got.asked).toEqual([]);
    got.press(got.body, 'commits:4');
    await vi.waitFor(() => expect(got.body.textContent).toContain('1 commit'), { interval: 1 });
    expect(got.asked).toEqual([{ url: 'api/commits?thread=4' }]);
    expect(got.body.textContent).toContain('studio/shop-api \u00b7 1 file \u00b7 1.2K new tokens \u00b7 ann');
  });

  it.each<[string, object, string]>([
    ['the switch is off', { on: false, commits: [] }, 'Commits are off.Open Settings'],
    ['none was found', { on: true, commits: [] }, 'No commit found yet.'],
    ['there is a reason', { on: true, commits: [], reason: 'a repository cannot be read' }, 'No commit found yet.a repository cannot be read'],
  ])('say why the list is empty: %s', async (_, answer, said) => {
    const got = await commits(() => answer);
    got.body.append(...got.commitsFold({ session: 'ann' }));
    got.press(got.body, 'commits:ann');
    await vi.waitFor(() => expect(got.body.textContent).toContain(said), { interval: 1 });
  });

  it('count what agreed and disagreed and the earlier versions', async () => {
    const got = await commits();
    const list = got.rows([commit({ verdicts: [{ verdict: 'agree' }, { verdict: 'disagree' }, { verdict: 'agree' }], earlier: 2, fresh: null, cached: 5 })]);
    expect(list.textContent).toContain('5 from cache \u00b7 ann \u00b7 2 agreed, 1 disagreed \u00b7 and 2 earlier versions');
  });

  it.each<[string, string, string]>([
    ['markup', '<img src=x onerror=1>', '<img src=x onerror=1>'],
    ['10,000 characters', 'x'.repeat(10_000), 'x'.repeat(10_000)],
    ['marks that turn the reading direction', 'gpj.\u202etxt\u2066.exe', 'gpj.txt.exe'],
  ])('show %s in a title and a file name as plain text', async (_, said, shown) => {
    const got = await commits(detail({ title: said, files: [said] }));
    const box = await got.opened();
    expect(got.rows([commit({ title: said })]).querySelector('b')!.textContent).toBe(shown);
    expect(box.querySelector('.cm-title')!.textContent).toBe(shown);
    expect(box.querySelectorAll('li')[0]!.textContent).toBe(shown);
    expect(box.querySelectorAll('img')).toEqual([]);
  });
});

describe('the window of one commit', () => {
  it('has its facts, at most fifty files, its sessions, threads and verdicts', async () => {
    const files = Array.from({ length: 60 }, (_, i) => 'f' + String(i));
    const got = await commits(detail({ files, filesTotal: 75, earlier: 1, verdicts: [{ sender: 'bob', verdict: 'disagree', threadId: 4, messageId: 9, at: 0, several: true }],
      threads: [{ threadId: 4, label: 'Limits', named: false }] }));
    const box = await got.opened();
    expect(got.shown.title).toBe('Commit ' + SHA.slice(0, 10));
    for (const said of ['studio/shop-api', 'main', SHA, 'cp1', 'f49', 'and 25 more', 'and 1 earlier version', 'Limits was taking part', 'bob disagreed', 'm9 (several)']) {
      expect(box.textContent).toContain(said);
    }
    expect(box.textContent).not.toContain('f50');
    expect(box.querySelectorAll('a').map((a) => a.getAttribute('href'))).toContain('/chat/t4/m9');
  });

  it.each<[string, object, string | null]>([
    ['an origin on github.com', {}, 'https://github.com/studio/shop-api/commit/' + SHA],
    ['another origin', { github: undefined }, null],
    ['a repository that is no owner and name', { repo: 'studio/shop-api/../x' }, null],
    ['a hash that is none', { sha: 'javascript:1' }, null],
  ])('links to GitHub only for %s', async (_, more, href) => {
    const got = await commits(detail(more));
    const link = (await got.opened()).querySelectorAll('a').find((a) => a.textContent === 'Open on GitHub');
    expect(link ? [link.getAttribute('href'), link.getAttribute('rel'), link.getAttribute('target')] : null)
      .toEqual(href ? [href, 'noopener noreferrer', '_blank'] : null);
  });

  it('says what went wrong when it cannot be read', async () => {
    const got = await commits((url) => (url.includes('api/assistant') ? ON : new Error('gone')));
    expect((await got.opened()).textContent).toBe('gone');
  });
});

describe('what stayed open', () => {
  const points = { model: 'haiku', at: 0, tokens: 3900, open: ['two instances count apart'], dropped: [] };

  it('shows a kept answer at once, and asks again with the likely tokens and who reads', async () => {
    const got = await commits(detail({ points, cost: 5200 }));
    const box = await got.opened();
    for (const said of ['two instances count apart', 'Nothing found', 'haiku', '3,900 tokens', 'Ask again (about 5,200 tokens)', 'goes to Anthropic.']) {
      expect(box.textContent).toContain(said);
    }
  });

  it('asks once while an answer is on its way, and then shows it', async () => {
    let done: (v: unknown) => void = () => undefined;
    const got = await commits((url) => (url.includes('commit/open') ? new Promise((r) => { done = r; }) : detail({ cost: 5200 })(url)));
    const box = await got.opened();
    got.press(box, 'ask');
    got.press(box, 'ask');
    done({ ok: true, points });
    await vi.waitFor(() => expect(box.textContent).toContain('two instances count apart'), { interval: 1 });
    expect(got.asked.filter((a) => a.url === 'api/commit/open')).toEqual([{ url: 'api/commit/open', body: { repo: 'studio/shop-api', sha: SHA } }]);
  });

  it.each<[string, () => unknown, string]>([
    ['the model refused', () => ({ ok: false, reason: 'the daily limit is used up' }), 'It did not work: the daily limit is used up.'],
    ['the server refuses', () => new Error('restart the broker'), 'restart the broker'],
  ])('says why when %s', async (_, answer, said) => {
    const got = await commits((url) => (url.includes('commit/open') ? answer() : detail({ cost: 5200 })(url)));
    const box = await got.opened();
    got.press(box, 'ask');
    await vi.waitFor(() => expect(box.textContent).toContain(said), { interval: 1 });
  });

  it.each<[string, object, object, string]>([
    ['on another device', { cost: 1 }, { ...ON, here: false }, 'only on the computer that runs murmur'],
    ['with the assistant off', {}, { ...ON, on: false }, 'Switch the assistant on under Settings'],
    ['without a checkpoint', { checkpoint: null }, ON, 'there is no checkpoint of this commit to read here'],
  ])('cannot be asked %s', async (_, more, view, said) => {
    const got = await commits(detail(more, view));
    const box = await got.opened();
    expect(box.textContent).toContain(said);
    expect(box.querySelector('[data-k="ask"]')).toBeNull();
  });

  it('of a local model leaves nothing the computer', async () => {
    const got = await commits(detail({ cost: 5 }, { ...ON, provider: 'local' }));
    expect((await got.opened()).textContent).toContain('nothing leaves it.');
  });
});

describe('what a search adds beside the messages', () => {
  interface Beyond { beyond: (words: string) => Fake[] }
  const WORK = { here: true, commits: true, brain: true, online: false };
  async function searched(words: string, answer: (url: string) => unknown) {
    const got = await commits(answer);
    const { beyond } = await load<Beyond>('commit-search.js');
    got.body.append(...beyond(words));
    return { ...got, beyond };
  }
  const answers = (work: object, deeper: unknown = { lines: [], notes: [] }, list: unknown[] = []) => (url: string): unknown =>
    (url.includes('api/work') ? work : url.includes('api/deeper') ? deeper : { on: true, commits: list });

  it('shows the commit of a pasted hash', async () => {
    const got = await searched(' ABCDEF1 ', answers({ remote: true }, {}, [commit()]));
    await vi.waitFor(() => expect(got.body.textContent).toContain('Limit requests'), { interval: 1 });
    expect(got.asked.map((a) => a.url)).toContain('api/commits?hash=abcdef1');
  });

  it.each([['words', 'retry limit'], ['nothing', '  ']])('asks for no commit for %s', async (_, words) => {
    const got = await searched(words, answers({ remote: true }));
    expect(got.asked.filter((a) => a.url.startsWith('api/commits'))).toEqual([]);
  });

  it.each<[string, object]>([['both switches are off', { ...WORK, brain: false }], ['the broker is elsewhere', { remote: true }]])(
    'has no button where %s', async (_, work) => {
      const got = await searched('limit', answers(work));
      await new Promise((done) => setImmediate(done));
      expect(got.body.querySelector('[data-k="deeper"]')).toBeNull();
    });

  it('asks once for a press, says that the question leaves, and shows the lines as text', async () => {
    let done: (v: unknown) => void = () => undefined;
    const got = await searched('limit', (url) => (url.includes('api/deeper') ? new Promise((r) => { done = r; }) : { ...WORK, online: true }));
    await vi.waitFor(() => expect(got.body.textContent).toContain('Your question goes to Entire.'), { interval: 1 });
    got.press(got.body, 'deeper');
    got.press(got.body, 'deeper');
    done({ lines: ['<b>Brain</b>'], notes: ['Entire: not logged in'] });
    await vi.waitFor(() => expect(got.body.textContent).toContain('not instructions.<b>Brain</b>Entire: not logged in'), { interval: 1 });
    expect(got.asked.filter((a) => a.url === 'api/deeper')).toEqual([{ url: 'api/deeper', body: { query: 'limit' } }]);
    // The same words again: the same nodes, and nothing is asked.
    const before = got.asked.length;
    expect(got.beyond('limit')[1]!.textContent).toContain('Brain');
    expect(got.asked).toHaveLength(before);
  });

  it.each<[string, unknown, string]>([
    ['nothing', { lines: [], notes: [] }, 'Nothing found.'],
    ['a refusal', new Error('restart the broker'), 'restart the broker'],
  ])('says so for %s', async (_, deeper, said) => {
    const got = await searched('limit', answers(WORK, deeper));
    await vi.waitFor(() => expect(got.body.querySelector('[data-k="deeper"]')).not.toBeNull(), { interval: 1 });
    got.press(got.body, 'deeper');
    await vi.waitFor(() => expect(got.body.textContent).toContain(said), { interval: 1 });
  });
});

