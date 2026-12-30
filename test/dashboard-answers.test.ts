import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser } from './fixtures/dom.js';
import { type Attention, attention, json, settle } from './fixtures/attention.js';

// Which buttons answer a message, and what one press on them does until the answer is out.
interface Answer { label: string; verdict: string; body: string; prefill: string }
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const YES = ['Yes', 'No'];
const APPROVE = ['Approve', 'Reject'];

describe('the answers of a message', () => {
  it.each<[string, string | null, string, string[]]>([
    ['options', 'question', 'Ready.\nCHOICE: Merge | Wait | Drop', ['Merge', 'Wait', 'Drop']],
    ['options of any kind, space after them', null, 'CHOICE:a|b  \n', ['a', 'b']],
    ['one option, which offers nothing', 'question', 'Shall I?\nCHOICE: Merge', YES],
    ['seven options', 'question', 'Shall I?\nCHOICE: 1|2|3|4|5|6|7', []],
    ['an option too long', 'question', 'Shall I?\nCHOICE: Merge | ' + 'x'.repeat(41), []],
    ['an empty option', 'action', 'Merge it.\nCHOICE: Merge | | Drop', []],
    ['the same option twice', 'question', 'Shall I?\nCHOICE: Merge | Merge', []],
    ['an option with a tag', 'question', 'Shall I?\nCHOICE: Merge | Ask @everyone', []],
    ['options that are not last', 'question', 'CHOICE: a | b\nWhat next?', []],
    ['a list of numbers', 'question', 'What next?\n1. Merge\n2. Wait', []],
    ['a question', 'question', 'Shall I merge it?', YES],
    ['an order as a question', 'question', 'Merge it and tell the team?', YES],
    ['a question after a heading', 'question', '**NEEDS SAM:** may I merge it?', YES],
    ['the first question of the first line', 'question', 'It is green. May I merge it? What else?\nWhy not?', YES],
    ['the last question of the text', 'question', 'The build.\nWhy is it red?\nShall I look?', YES],
    ['an open question', 'question', 'Which one do you want?', []],
    ['one thing or another', 'question', 'Shall I merge it or wait?', []],
    ['an open word in code', 'question', 'Shall I run `npm run why or what`?', YES],
    ['a question in a block of code', 'question', 'The log:\n```\nretry?\n```', []],
    ['an address that ends in a question mark', 'question', 'Look at https://example.com/list?', []],
    ['a link', 'question', 'Shall I take [this one](https://example.com/or?a=1)?', YES],
    ['no question', 'question', 'Waiting for you.', []],
    ['an action', 'action', 'Merge the branch.', APPROVE],
    ['an action that asks', 'action', 'May I merge the branch?', APPROVE],
    ['an answer that quotes a question', 'answer', 'Your question: is one enough?\nIt is.', APPROVE],
    ['no kind, a question', null, 'May I merge the branch?', YES],
    ['no kind', null, 'Merged the branch.', APPROVE],
    ['no kind, an open question', null, 'What do you think?', []],
    ['no text', null, '', APPROVE],
    ['any objections', 'question', 'Any objections?', []],
    ['an objection', 'question', 'Is there one objection?', []],
    ['mind', 'question', 'Do you mind if I merge?', []],
    ['a reason', 'question', 'Is there a reason to wait?', []],
    ['reasons', 'question', 'Do you see reasons against it?', []],
    ['or, after the question', 'question', 'Shall I merge it? Or wait.', []],
    ['or, on the next line', null, 'Shall I merge it?\n- or leave it.', []],
    ['or, further on', 'question', 'Shall I merge it? It is green. Or so it says.', YES],
    ['a question asked before', 'question', 'Done for today.\n\nAsked before: May I merge?', []],
    ['options before what was asked before', 'question', 'Ready?\nCHOICE: a | b\n\nAsked before: May I?\n\nAsked before: Shall I?\n', ['a', 'b']],
    ['an option with a character nobody sees', 'question', 'Shall I?\nCHOICE: Merge | Wa\u200bit', []],
    ['an option that turns the writing round', 'question', 'Shall I?\nCHOICE: Merge | \u202etiaW', []],
  ])('%s', async (_, kind, body, labels) => {
    const { answersTo } = await load<{ answersTo: (m: object) => Answer[] }>('answers.js');
    expect(answersTo({ kind, body }).map((a) => a.label)).toEqual(labels);
  });

  it.each<[string, string, string | null]>([
    ['the one that asks', 'The build is green.\nShall I merge it? It takes a minute.', 'Shall I merge it?'],
    ['code and an address as written', 'Done.\nShall I run `npm test` on [this](https://example.com/a?b=1)?', 'Shall I run `npm test` on [this](https://example.com/a?b=1)?'],
    ['after a block of code', '```\nx?\n```\nShall I?', 'Shall I?'],
    ['none for options', 'Shall I?\nCHOICE: Yes | No', null],
    ['none for an open question', 'Which one?', null],
    ['none for no question', 'Done.', null],
  ])('the sentence a yes answers: %s', async (_, body, sentence) => {
    const { yesNoSentence } = await load<{ yesNoSentence: (m: object) => string | null }>('answers.js');
    expect(yesNoSentence({ kind: null, body })).toBe(sentence);
  });

  it.each([
    ['CHOICE: Merge | Wait', { label: 'Merge', verdict: 'choice', body: 'CHOICE Merge', prefill: 'CHOICE Merge ' }],
    ['May I?', { label: 'Yes', verdict: 'agree', body: 'AGREE yes', prefill: 'AGREE ' }],
    ['Done.', { label: 'Approve', verdict: 'agree', body: 'AGREE approved', prefill: 'AGREE ' }],
  ])('what %s sends', async (body, first) => {
    const { answersTo } = await load<{ answersTo: (m: object) => Answer[] }>('answers.js');
    expect(answersTo({ kind: null, body })[0]).toEqual(first);
  });
});

describe('a press on an answer', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  const says = 'May I merge it?';
  const labels = (p: Attention, row = 0): string[] => p.rows()[row]!.querySelector('.ask-acts')!.querySelectorAll('button').map((b) => b.textContent);
  const press = async (p: Attention, i = 0, row = 0): Promise<Fake> => {
    const b = p.rows()[row]!.querySelector('[data-k="ans' + String(i) + '"]')!;
    b.focus();
    b.click();
    await settle();
    return b;
  };
  const yes = (id: number): object => ({ messageId: id, body: 'AGREE yes', verdict: 'agree' });
  const no = (id: number): object => ({ messageId: id, body: 'DISAGREE no', verdict: 'disagree' });

  it('counts down in its place, is said once, and sends after five seconds', async () => {
    const p = await attention([5], { says });
    await settle();
    expect(labels(p)).toEqual(['Yes', 'No']);
    await press(p);
    expect(labels(p)).toEqual(['Yes, in 5 s', 'No', 'Undo', 'Add words']);
    expect(p.focused()).toBe('ans0');
    await settle(4_000);
    // The text of the one node changes; nothing is drawn or said again.
    expect(p.said()).toEqual(['Yes is sent in 5 seconds. Undo takes it back.']);
    expect(p.sent).toEqual([]);
    p.inbox([]);
    await settle(1_000);
    expect([p.sent, p.rows()]).toEqual([[yes(5)], []]);
    expect(p.toasts()).toContain('Answered and marked done');
  });

  it('sends nothing after Undo, and gives the focus to the answers', async () => {
    const p = await attention([5], { says });
    await settle();
    await press(p, 1);
    p.button('Undo').focus();
    p.button('Undo').click();
    await settle(10_000);
    expect([p.sent, labels(p), p.focused(), p.said().at(-1)]).toEqual([[], ['Yes', 'No'], 'ans0', 'Nothing was sent.']);
  });

  it('sends at once on a second press, which the second click of a double-click is not', async () => {
    const p = await attention([5], { says });
    await settle();
    await press(p);
    p.rows()[0]!.querySelector('[data-k="ans0"]')!.dispatch('click', { detail: 2 });
    await settle();
    expect(p.sent).toEqual([]);
    await press(p);
    expect(p.sent).toEqual([yes(5)]);
  });

  it('takes another answer to the same message in place of the first', async () => {
    const p = await attention([5], { says });
    await settle();
    await press(p);
    await settle(4_000);
    await press(p, 1);
    expect(labels(p)).toEqual(['Yes', 'No, in 5 s', 'Undo', 'Add words']);
    await settle(5_000);
    expect(p.sent).toEqual([no(5)]);
  });

  it('sends the first when another message is answered', async () => {
    const p = await attention([5, 6], { says });
    await settle();
    let arrive: (r: Response) => void = () => {};
    p.reply.answer = () => new Promise((done) => { arrive = done; });
    await press(p);
    await press(p, 1, 1);
    expect([p.sent, labels(p), labels(p, 1)]).toEqual([[yes(5)], ['Yes, sending', 'No'], ['Yes', 'No, in 5 s', 'Undo', 'Add words']]);
    // Neither is pressed again while it is on its way.
    await press(p, 0, 0);
    await press(p, 1, 0);
    expect([p.sent, labels(p, 1)]).toEqual([[yes(5)], ['Yes', 'No, in 5 s', 'Undo', 'Add words']]);
    arrive(new Response('{}'));
    await settle(5_000);
    expect(p.sent).toEqual([yes(5), no(6)]);
  });

  it.each([['is left', false, [yes(5)]], ['is left with nothing pressed', true, []], ['was signed out', null, []]])('when the page %s', async (_, undone, sent) => {
    const p = await attention([5], { says });
    await settle();
    await press(p);
    if (undone) p.button('Undo').click();
    if (undone === null) p.signOut();
    p.leave();
    await settle();
    expect(p.sent).toEqual(sent);
  });

  it('opens the box with the answer on Add words, and sends nothing by itself', async () => {
    const p = await attention([5], { says: 'CHOICE: Merge | Wait' });
    await settle();
    await press(p, 1);
    expect(labels(p)).toEqual(['Merge', 'Wait, in 5 s', 'Undo', 'Add words']);
    p.button('Add words').click();
    await settle(10_000);
    expect([p.sent, p.box().value, labels(p)]).toEqual([[], 'CHOICE Wait ', []]);
    p.box().type('CHOICE Wait until lunch');
    p.button('Send and mark done').click();
    await settle();
    expect(p.sent).toEqual([{ messageId: 5, body: 'CHOICE Wait until lunch', verdict: 'choice' }]);
  });

  it.each([
    ['nothing', '', 'CHOICE Wait '],
    ['a bare word', 'AGREE', 'CHOICE Wait '],
    ['words', 'begun in Chat', 'CHOICE Wait begun in Chat'],
    ['the same answer by hand', 'CHOICE Wait begun', 'CHOICE Wait begun'],
  ])('puts the picked answer before %s when words are added', async (_, body, value) => {
    const p = await attention([5], { says: 'CHOICE: Merge | Wait', drafts: { 1: { body } } });
    await settle();
    await press(p, 1);
    p.button('Add words').click();
    await settle(10_000);
    expect([p.box().value, p.sent]).toEqual([value, []]);
    // Escape closes the box; nothing the owner typed is lost with it.
    p.host.querySelector('.ans')!.dispatch('keydown', { key: 'Escape' });
    expect(p.drafts()[1]?.body ?? '').toBe(value === 'CHOICE Wait ' ? '' : value);
  });

  it('puts another answer in place of the one picked before', async () => {
    const p = await attention([5], { says: 'CHOICE: Merge | Wait', drafts: { 1: { body: 'begun' } } });
    await settle();
    for (const i of [1, 0]) {
      await press(p, i);
      p.button('Add words').click();
      await settle();
      if (i) p.host.querySelector('.ans')!.dispatch('keydown', { key: 'Escape' });
    }
    expect(p.box().value).toBe('CHOICE Merge begun');
  });

  it.each<[string, (p: Attention) => Promise<void>]>([
    ['the stream brings', async () => { (await load<{ redraw: (part: string, id: number) => void }>('state.js')).redraw('edited', 5); }],
    ['the inbox lists', async (p) => { p.broker.line = 'Other words'; await (await load<{ loadInbox: () => Promise<void> }>('store.js')).loadInbox(); p.paint(); }],
  ])('draws the answers anew and sends nothing for new words %s', async (_, edit) => {
    const p = await attention([5], { says });
    await settle();
    await press(p);
    p.button('Answer').focus();
    p.rows()[0]!.querySelector('[data-k="ans0"]')!.focus();
    p.broker.says = 'CHOICE: Merge | Wait';
    await edit(p);
    await settle();
    expect([labels(p), p.toasts()]).toEqual([['Merge', 'Wait'], 'm5 was asked again, so your answer was not sent.']);
    await settle(10_000);
    expect(p.sent).toEqual([]);
  });

  it('reads the question in the open box again, and says nothing without a countdown', async () => {
    const p = await attention([5], { says });
    await settle();
    p.button('Answer').click();
    await settle();
    p.broker.says = 'Shall I drop it?';
    const { redraw } = await load<{ redraw: (part: string, id: number) => void }>('state.js');
    redraw('edited', 5);
    // Of a message no row shows: nothing to do.
    redraw('edited', 77);
    await settle();
    expect([p.host.querySelector('.ans-q')!.textContent, p.toasts()]).toEqual(['Shall I drop it?', '']);
  });

  it.each<[string, number | undefined, number, string[]]>([
    ['a way', 3, 0, ['Sent just before /chat/t1/m3']],
    ['a way that counts one file', 3, 1, ['Sent just before (1 file) /chat/t1/m3']],
    ['a way that counts two files', 3, 2, ['Sent just before (2 files) /chat/t1/m3']],
    ['a way though its files cannot be read', 3, -1, ['Sent just before /chat/t1/m3']],
    ['no way', undefined, 0, []],
  ])('has %s to what a question took in, above its box', async (_n, joins, files, links) => {
    const p = await attention([5], { joins, files });
    p.button('Answer').click();
    await settle();
    const found = p.host.querySelector('.ans-q')?.querySelectorAll('a') ?? [];
    expect(found.map((a) => a.textContent + ' ' + a.getAttribute('href'))).toEqual(links);
  });

  it('keeps the newest words when an older read answers last', async () => {
    const p = await attention([5], { says: null });
    await settle();
    const { redraw } = await load<{ redraw: (part: string, id: number) => void }>('state.js');
    p.broker.says = says;
    redraw('edited', 5);
    p.broker.says = 'CHOICE: Merge | Wait';
    redraw('edited', 5);
    await settle();
    expect(labels(p)).toEqual(['Merge', 'Wait']);
  });

  it.each<[string, string | undefined, string, string, boolean]>([
    ['in the title, which shows whole', 'May I merge it?', says, '', true],
    ['under a label in the title', 'NEEDS SAM: may I merge it?', 'NEEDS SAM: may I merge it?', '', true],
    ['not in the title', 'The build is green', 'The build is green\nMay I merge it?', 'May I merge it?', false],
    ['of no matter: other answers', 'Which one?', 'Which one?\nCHOICE: a | b', '', false],
  ])('shows the sentence a Yes answers: %s', async (_, line, body, under, whole) => {
    const p = await attention([5], { says: body, line });
    await settle();
    const said = p.rows()[0]!.querySelector('.ask-said')!;
    expect([said.hidden ? '' : said.textContent, p.rows()[0]!.querySelector('b')!.classList.contains('whole')]).toEqual([under, whole]);
  });

  it('reads a text that failed again at a later paint, and not by itself', async () => {
    const p = await attention([5], { says: null });
    await settle(10_000);
    const reads = (): number => p.asked.filter((x) => x === 'GET thread').length;
    expect(reads()).toBe(1);
    p.broker.says = says;
    p.paint();
    p.paint();
    await settle();
    p.paint();
    expect([reads(), labels(p)]).toEqual([2, ['Yes', 'No']]);
  });

  it('draws the buttons anew when the countdown ends signed out', async () => {
    const p = await attention([5], { says });
    await settle();
    await press(p);
    p.signOut();
    await settle(5_000);
    expect([labels(p), p.sent]).toEqual([['Yes', 'No'], []]);
  });

  it.each([['Enter held down', 'Enter', true, 1], ['Enter', 'Enter', false, 0], ['Tab held down', 'Tab', true, 0]])('a key on a button: %s', async (_, key, repeat, stopped) => {
    const p = await attention([5], { says });
    await settle();
    const preventDefault = vi.fn();
    p.rows()[0]!.querySelector('[data-k="ans0"]')!.dispatch('keydown', { key, repeat, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(stopped);
  });

  it('keeps a pressed answer for the next page, which sends it once and marks it done', async () => {
    const first = await attention([5], { says });
    await settle();
    first.reply.answer = () => new Promise(() => {});
    await press(first);
    await press(first);
    const kept = first.drafts();
    expect(Object.keys(kept)).toHaveLength(1);
    const next = await attention([5], { says, drafts: kept });
    // The first one had arrived: the broker refuses the same message again.
    next.reply.answer = async () => new Response(JSON.stringify({ error: { code: 'duplicate', message: 'sent already' } }), { status: 409 });
    const { resume } = await load<{ resume: () => void }>('box.js');
    resume();
    resume();
    await settle();
    expect([next.sent, next.asked.filter((x) => x === 'POST ack').length, next.drafts(), next.toasts()]).toEqual([[yes(5)], 1, {}, '']);
  });

  const gone = (p: Attention, ids: number[]) => async (): Promise<void> => {
    p.inbox(ids);
    await (await load<{ loadInbox: () => Promise<void> }>('store.js')).loadInbox();
  };
  const reply = { messageId: 5, body: 'Not before lunch.' };
  it.each<[string, (p: Attention) => Promise<void>, object[], string]>([
    // The key e, Mark all done and the bulk actions all come here.
    ['it is marked done', async () => { await (await load<{ markDone: (ids: number[], o: object) => Promise<number> }>('store.js')).markDone([6, 5], { lenient: true }); }, [], ''],
    ['a box answers it', async () => {
      const { makeComposer } = await load<{ makeComposer: (o: object) => { body: Fake; send: () => Promise<void> } }>('box.js');
      const box = makeComposer({ button: document.createElement('button'), threadId: 1, rows: 1, to: () => ['alpha'], replying: () => ({ id: 5, sender: 'alpha' }),
        take: () => ({ done: async () => undefined, fail: () => undefined }) });
      box.body.type(reply.body);
      await box.send();
    }, [reply], ''],
    ['it was settled elsewhere', async (p) => gone(p, [6])(), [], 'm5 no longer waits for you. Your answer was not sent.'],
    ['another one was settled elsewhere', async (p) => gone(p, [5])(), [yes(5)], 'Answered and marked done'],
  ])('when %s, the countdown sends only what is still wanted', async (_, settled, sent, said) => {
    const p = await attention([5, 6], { says });
    await settle();
    await press(p);
    await settled(p);
    const first = p.toasts();
    await settle(5_000);
    expect(p.sent).toEqual(sent);
    // A notice goes after a few seconds.
    expect(first + p.toasts()).toContain(said);
  });

  it('waits for the inbox to list a message before it takes its absence for an answer', async () => {
    const p = await attention([5], { says });
    await settle();
    Object.assign((await load<{ state: object }>('state.js')).state, { inbox: null });
    await press(p);
    await gone(p, [])();
    p.inbox([5]);
    await gone(p, [5])();
    expect(p.toasts()).toBe('');
    await gone(p, [])();
    await settle(10_000);
    expect(p.sent).toEqual([]);
  });

  it('says what was refused and gives the buttons back', async () => {
    const p = await attention([5], { says });
    p.reply.answer = async () => new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'too many' } }), { status: 429 });
    await settle();
    await press(p);
    await press(p);
    await settle();
    expect(labels(p)).toEqual(['Yes', 'No']);
    expect(p.toasts()).toContain('Not sent in "reply to m5": too many');
  });

  it('leaves a row its Answer button when its text cannot be read', async () => {
    const p = await attention([5], { says: null });
    await settle();
    expect([labels(p), p.button('Answer').textContent]).toEqual([[], 'Answer']);
  });
});

// The same buttons under a message in Chat, and the thread's box they open.
describe('the answers in Chat', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  interface Message { id: number; threadId: number; seq: number; sender: string; kind: string; body: string; createdAt: number; truncated?: boolean; joins?: number; inReplyTo?: number; deliveries: object[] }
  const message = (body: string, state = 'delivered'): Message => ({ id: 5, threadId: 1, seq: 1, sender: 'alpha', kind: 'question', body, createdAt: 5, deliveries: [{ recipient: 'you', state }] });

  async function chat(m: Message, earlier?: Message) {
    vi.useFakeTimers({ now: 1_000_000 });
    vi.resetModules();
    const body = fakeBrowser();
    const sent: unknown[] = [];
    const asked: string[] = [];
    let onChange: (ev: { data: string }) => void = () => {};
    vi.stubGlobal('EventSource', class { addEventListener(type: string, fn: typeof onChange): void { if (type === 'change') onChange = fn; } close(): void {} });
    vi.stubGlobal('navigator', { platform: 'test' });
    vi.stubGlobal('fetch', async (url: string, o: { method: string; body?: string }) => {
      const path = url.replace(/^.*?api\//, '').replace(/\?.*$/, '');
      asked.push(o.method + ' ' + path);
      if (path === 'ack') sent.push(JSON.parse(o.body!));
      if (path === 'thread') return json({ messages: [{ ...m, body: 'The whole of it.\nCHOICE: c | d' }] });
      return json(path === 'inbox' ? { threads: [], unreadTotal: 0 } : { acknowledged: [5] });
    });
    const { el } = await load<{ el: Record<string, unknown> }>('dom.js');
    const view = document.createElement('div') as unknown as Fake;
    const toasts = document.createElement('div') as unknown as Fake;
    Object.assign(el, { view, toasts, signin: { hidden: true }, live: document.createElement('div'), conn: document.createElement('div'), connText: document.createElement('span') });
    body.append(view, toasts);
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    Object.assign(state, { owner: 'you', skew: 0, thread: { id: 1, messages: [m, ...(earlier ? [earlier] : [])], waits: new Map() } });
    const cards = await load<{ card: (m: Message, o?: object) => Fake; folded: (list: Message[]) => { shown: Message[]; before: Map<number, Message> }; linkTalk: (talk: object) => void }>('cards.js');
    const replies: unknown[] = [];
    let synced = 0;
    cards.linkTalk({ reply: (_: Message, o: unknown) => replies.push(o), sync: () => { synced += 1; } });
    const { shown, before } = cards.folded(earlier ? [earlier, m] : [m]);
    view.append(...shown.map((x) => cards.card(x, { before: before.get(x.id) })));
    (await load<{ connectSSE: () => void }>('stream.js')).connectSSE();
    const acts = (): Fake => view.querySelector('.msg-acts')!;
    return {
      synced: () => synced, view, sent, asked, replies, toasts: () => toasts.textContent,
      labels: () => acts().querySelectorAll('button').map((b) => b.textContent),
      press: async (name: string) => {
        const b = acts().querySelectorAll('button').find((x) => x.textContent.startsWith(name))!;
        b.dispatch('click', { currentTarget: b });
        await settle();
      },
      change: async (now: Partial<Message>) => { onChange({ data: JSON.stringify({ ...m, ...now }) }); await settle(); },
    };
  }

  it('stands under a waiting message: the answers, Answer and Mark done', async () => {
    const p = await chat(message('May I?'));
    expect(p.labels()).toEqual(['Yes', 'No', 'Answer', 'Mark done']);
    await p.press('Answer');
    await p.press('Yes');
    expect(p.labels()).toEqual(['Yes, in 5 s', 'No', 'Undo', 'Add words']);
    await p.press('Add words');
    expect(p.replies).toEqual([undefined, expect.objectContaining({ prefill: 'AGREE ' })]);
    await p.press('Mark done');
    expect([p.sent, p.labels()]).toEqual([[{ ids: [5] }], ['Reply']]);
  });

  it.each<[string, object[] | undefined, string]>([
    ['', undefined, ''],
    [', and says it carries a file', [{ id: 1, name: 'a.txt', type: 'text/plain', size: 1 }], ' (1 file)'],
  ])('holds what was sent just before a question in one fold, with no actions of its own%s', async (_, files, said) => {
    const did: Message = { ...message('Dropped.\nIt took 4 s.', 'acknowledged'), id: 4, inReplyTo: 2, ...(files ? { files } : {}) };
    const ask: Message = { ...message('And the other one?'), joins: 4 };
    const p = await chat(ask, did);
    const fold = p.view.querySelector('#m-4')!;
    expect([fold.tag, fold.dataset.id, fold.querySelector('summary')!.textContent]).toEqual(['details', '4', 'Sent just before' + said + ': Dropped.']);
    expect([fold.querySelector('.msg-acts'), p.view.querySelectorAll('article').length]).toEqual([null, 1]);
    // What became of it arrives: the fold takes it, and the question's own text stays as it is.
    await p.change(did);
    expect(p.view.querySelector('.msg-body')!.textContent).toContain('And the other one?');
    // The question no longer holds it: the conversation is read again.
    const before = p.synced();
    await p.change({ joins: undefined });
    expect([before, p.synced()]).toEqual([0, 1]);
  });

  it('writes the new words of a folded message into the fold', async () => {
    const did: Message = { ...message('Dropped.', 'acknowledged'), id: 4, inReplyTo: 2 };
    const p = await chat({ ...message('And the other one?'), joins: 4 }, did);
    await p.change({ ...did, body: 'Kept.\nAll of it.', deliveries: [] });
    const fold = p.view.querySelector('#m-4')!;
    expect(fold.querySelector('summary')!.textContent).toBe('Sent just before: Kept.');
    expect(fold.querySelector('.before-body')!.textContent).toContain('All of it.');
  });

  it('keeps the card of a conversation\'s first message, which a question under it took in', async () => {
    const p = await chat({ ...message('Go on?'), joins: 4 }, { ...message('Start.'), id: 4 });
    expect(p.view.querySelectorAll('article').length).toBe(2);
  });

  it('is one Reply button under a settled message', async () => {
    const p = await chat(message('May I?', 'replied'));
    expect(p.labels()).toEqual(['Reply']);
    await p.press('Reply');
    expect(p.replies).toEqual([undefined]);
  });

  it.each<[string, Partial<Message>, string[]]>([
    ['new words', { body: 'CHOICE: a | b' }, ['a', 'b']],
    ['new words too long for the stream', { body: 'The whole', truncated: true }, ['c', 'd']],
  ])('draws %s with their own answers and stops the countdown', async (_, now, labels) => {
    const p = await chat(message('May I?'));
    await p.press('Yes');
    await p.change(now);
    expect(p.labels()).toEqual([...labels, 'Answer', 'Mark done']);
    expect(p.toasts()).toContain('m5 was asked again, so your answer was not sent.');
    await settle(10_000);
    expect(p.asked).not.toContain('POST reply');
  });

  it.each<[string, string, string]>([['nothing', '', ''], ['words', 'begun in Chat', 'begun in Chat']])('adds words over %s in the thread box, and Escape keeps them', async (_, typed, left) => {
    const m = message('CHOICE: Merge | Wait');
    await chat(m);
    const { buildDock } = await load<{ buildDock: (t: object, o: object) => { node: Fake; handle: { reply: (m: Message, o: object) => void } } }>('dock.js');
    sessionStorage.setItem('murmur-drafts', '{}');
    const dk = buildDock({ id: 1, messages: [], conv: { root: 5, messages: [m] } }, { root: 5 });
    const box = dk.node.querySelector('textarea.dock-ta')!;
    box.type(typed);
    const pick = (word: string): object => ({ verdict: 'choice', prefill: 'CHOICE ' + word + ' ' });
    dk.handle.reply(m, pick('Merge'));
    dk.handle.reply(m, pick('Wait'));
    expect(box.value).toBe('CHOICE Wait ' + typed);
    box.dispatch('keydown', { key: 'Escape' });
    // With nobody else to answer, the box answers nobody; else it answers by itself again.
    expect(box.value).toBe(left);
  });
});
