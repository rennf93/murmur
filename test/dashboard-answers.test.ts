import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Fake } from './fixtures/dom.js';
import { type Attention, attention, settle } from './fixtures/attention.js';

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
  ])('%s', async (_, kind, body, labels) => {
    const { answersTo } = await load<{ answersTo: (m: object) => Answer[] }>('answers.js');
    expect(answersTo({ kind, body }).map((a) => a.label)).toEqual(labels);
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

  it('keeps what the owner had typed when words are added', async () => {
    const p = await attention([5], { says, drafts: { 1: { body: 'begun in Chat' } } });
    await settle();
    await press(p);
    p.button('Add words').click();
    await settle();
    expect(p.box().value).toBe('begun in Chat');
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
