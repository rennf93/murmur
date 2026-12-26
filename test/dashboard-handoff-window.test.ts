// The window of a handoff: what it asks for, what Copy and Save give, and what closing it gives up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fake, fakeBrowser } from './fixtures/dom.js';

const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const { withSummary } = await load<{ withSummary: (page: string, summary: object) => string }>('handoff-text.js');
const path = (name: string): string => new URL('../dashboard/' + name, import.meta.url).pathname;

const PAGE = '# Handoff: ada\n\n## How to go on\n1. Go on.\n';
const SUMMARY = { about: 'The importer.', stands: 'Half done.', next: 'Test it.', open: [], model: 'haiku', tokens: 9 };
const VIEW = { here: true, on: true, provider: 'claude', model: 'haiku' };
const FILE = 'murmur-ada-2026-12-26.md';

/** handoff-window.js over a fake page. `answer` is what a request gets, by address. */
async function opened(answer: (url: string) => unknown, of: object = { session: 'ada' }) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  const body = fakeBrowser();
  const asked: Array<{ url: string; body?: unknown; signal: AbortSignal }> = [];
  vi.stubGlobal('fetch', async (url: string, o: { body?: string; signal: AbortSignal }) => {
    asked.push({ url: url.slice(url.indexOf('api/')), signal: o.signal, ...(o.body ? { body: JSON.parse(o.body) as unknown } : {}) });
    const got = await answer(url);
    return got instanceof Error ? { ok: false, status: 409, json: async () => ({ error: { message: got.message } }) }
      : { ok: true, status: 200, json: async () => got };
  });
  const shown = { title: '', close: () => {} };
  vi.doMock(path('new-group.js'), () => ({
    win: (title: string, parts: Fake[], _focus: null, close: () => void) => { Object.assign(shown, { title, close }); body.append(...parts); },
  }));
  const used = { copied: vi.fn(), saved: vi.fn(), said: vi.fn() };
  vi.doMock(path('windows.js'), () => ({ copyText: used.copied, toast: used.said, copyBtn: () => document.createElement('button') }));
  vi.doMock(path('download.js'), () => ({ download: used.saved, size: (n: number) => n + ' B' }));
  (await load<{ openHandoff: (of: object) => void }>('handoff-window.js')).openHandoff(of);
  const button = (text: string): Fake => body.querySelectorAll('button').find((b) => b.textContent.startsWith(text))!;
  const pre = body.querySelector('pre')!;
  const text = (want: string): Promise<void> => vi.waitFor(() => expect(body.textContent).toContain(want), { interval: 1 });
  return { body, asked, shown, used, button, pre, text };
}
const server = (more: object = {}, summary: unknown = { ok: true, summary: SUMMARY }) => (url: string): unknown =>
  (url.includes('api/assistant') ? VIEW : url.includes('summary') ? summary : { page: PAGE, ...more });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('the handoff window', () => {
  it.each<[object, string, string, string]>([
    [{ session: 'ada' }, 'Handoff of ada', 'murmur handoff ada', 'api/handoff?session=ada'],
    [{ thread: 12 }, 'Handoff of thread t12', 'murmur handoff thread 12', 'api/handoff?thread=12'],
    [{ group: 'rocket' }, 'Handoff of @rocket', 'murmur handoff group rocket', 'api/handoff?group=rocket'],
  ])('of %j says of what, asks for it and names the command', async (of, title, command, url) => {
    const got = await opened(server(), of);
    expect([got.shown.title, got.body.querySelector('code')!.textContent, got.asked[0]!.url]).toEqual([title, command, url]);
  });

  it('opens at once, with Copy and Save off until the page is there', async () => {
    const got = await opened(server());
    expect(got.body.textContent).toContain('Writing the page, this can take a few seconds');
    expect([got.button('Copy').disabled, got.button('Save').disabled, got.pre.hidden]).toEqual([true, true, true]);
    await got.text('# Handoff: ada');
    expect([got.button('Copy').disabled, got.button('Save').disabled, got.pre.hidden]).toEqual([false, false, false]);
    expect(got.button('Add a summary')).toBeUndefined();
    got.button('Copy').click();
    expect(got.used.copied).toHaveBeenCalledWith(PAGE, 'the page');
    got.button('Save').click();
    expect(got.used.saved.mock.calls[0]![0]).toBe(FILE);
    expect(await (got.used.saved.mock.calls[0]![1] as Blob).text()).toBe(PAGE);
    expect(got.used.said).toHaveBeenCalledWith(FILE + ', ' + String(PAGE.length) + ' B');
  });

  it('says first what to do, and what is hidden directly above Copy and Save', async () => {
    const got = await opened(() => new Promise(() => {}));
    const said = got.body.children.map((c) => c.textContent);
    const at = (words: string): number => said.findIndex((text) => text.startsWith(words));
    expect(at('Give this page to a new session, and it goes on from here.')).toBe(at('Or type this there:') - 1);
    expect(at('Or type this there:')).toBe(at('murmur handoff ada') - 1);
    expect(at('What looks like a key is hidden')).toBe(at('CopySave') - 1);
  });

  it('scrolls to the summary when it comes, and leaves the focus', async () => {
    const got = await opened(server({ cost: 5200 }));
    await got.text('Add a summary');
    const seen: string[] = [];
    vi.spyOn(Fake.prototype, 'scrollIntoView').mockImplementation(function (this: Fake) { seen.push(this.textContent); });
    const focus = document.activeElement;
    got.button('Add a summary').click();
    await got.text('Ask again');
    expect([seen, document.activeElement === focus]).toEqual([['## Summary'], true]);
  });

  it('adds a summary of the page as it first came, also when asked again', async () => {
    const got = await opened(server({ cost: 5200 }));
    await got.text('Add a summary (about 5,200 tokens)');
    expect(got.body.textContent).toContain('A summary sends this page to Anthropic.');
    got.button('Add a summary').click();
    got.button('Asking...').click();
    await got.text('Ask again (about 5,200 tokens)');
    got.button('Ask again').click();
    await got.text('Ask again (about 5,200 tokens)');
    expect(got.asked.filter((a) => a.body !== undefined).map((a) => a.body)).toEqual([{ page: PAGE }, { page: PAGE }]);
    got.button('Copy').click();
    expect(got.used.copied.mock.calls[0]![0]).toBe(got.pre.textContent);
    expect(got.pre.textContent).toBe(withSummary(PAGE, SUMMARY));
  });

  it.each<[string, unknown, string]>([
    ['refuses', { ok: false, reason: 'the daily limit is used up' }, 'It did not work: the daily limit is used up.'],
    ['fails', new Error('restart the broker'), 'restart the broker'],
  ])('says why where the summary %s, and the page stays', async (_what, answer, said) => {
    const got = await opened(server({ cost: 5200 }, answer));
    await got.text('Add a summary');
    got.button('Add a summary').click();
    await got.text(said);
    expect([got.pre.textContent, got.button('Add a summary').textContent]).toEqual([PAGE, 'Add a summary (about 5,200 tokens)']);
  });

  it('says of a model on the own network that nothing leaves it', async () => {
    const got = await opened((url) => (url.includes('api/assistant') ? { ...VIEW, provider: 'local' } : { page: PAGE, cost: 1 }));
    await got.text('A summary is read on your network: nothing leaves it.');
  });

  it('offers no summary where it cannot say who would read it', async () => {
    const got = await opened((url) => (url.includes('api/assistant') ? new Error('no') : { page: PAGE, cost: 1 }));
    await got.text('# Handoff: ada');
    expect(got.button('Add a summary')).toBeUndefined();
  });

  it('says why the page is not there, and asks once more', async () => {
    let tries = 0;
    const got = await opened(() => (++tries === 1 ? new Error('no such session') : { page: PAGE }));
    await got.text('no such session');
    expect(got.button('Copy').disabled).toBe(true);
    got.button('Try again').click();
    await got.text('# Handoff: ada');
    expect(got.button('Try again').hidden).toBe(true);
  });

  it('gives the request up when it is closed', async () => {
    const got = await opened(() => new Promise(() => {}));
    expect(got.asked[0]!.signal.aborted).toBe(false);
    got.shown.close();
    expect(got.asked[0]!.signal.aborted).toBe(true);
  });
});
