import { describe, expect, it } from 'vitest';

// The facts the column of starting messages and the conversation beside it read.
const roots = await import(new URL('../dashboard/roots.js', import.meta.url).href) as {
  wantedOf: (page: string, args: string[], query: Record<string, string>) => { m: number | null; c: number | null };
  newRoot: (m: object, owner: string) => Row;
  withReply: (row: Row, m: object, owner: string) => Row;
  replyTarget: (list: Msg[], owner: string, waiting: (m: Msg) => boolean) => Msg | null;
  saysTo: (list: Msg[], i: number) => number | null;
  newDay: (before: Msg | undefined, m: Msg) => boolean;
};
interface Msg { id: number; sender: string; inReplyTo?: number | null; createdAt: number; waits?: boolean }
interface Row { replies: number; lastReplyAt: number | null; repliers: string[]; waitsFor: string[] }

const msg = (id: number, sender: string, more: Partial<Msg> & Record<string, unknown> = {}): Msg => ({ id, sender, createdAt: id, ...more });
const ask = (sender: string, kind: string, to: string, more: object = {}): Msg => msg(5, sender, { kind, deliveries: [{ recipient: to }], ...more });

describe('what an address asks for beside a thread', () => {
  it.each<[string, string, string[], Record<string, string>, number | null, number | null]>([
    ['a message in Chat', 'chat', ['t12', 'm34'], {}, 34, null],
    ['a conversation in Chat', 'chat', ['t12', 'c33'], {}, null, 33],
    ['a thread alone', 'chat', ['t12'], { m: '1' }, null, null],
    ['a message where the view is lent', 'group', ['api', 'conversation'], { m: '34' }, 34, null],
    ['a conversation where the view is lent', 'group', ['api', 'conversation'], { c: '33' }, null, 33],
    ['words that are no number', 'group', ['api'], { m: 'x', c: '' }, null, null],
  ])('reads %s', (_n, page, args, query, m, c) => {
    expect(roots.wantedOf(page, args, query)).toEqual({ m, c });
  });
});

describe('a row of the column', () => {
  it.each<[string, Msg, string[]]>([
    ['a question to the owner', ask('ann', 'question', 'sam'), ['sam']],
    ['an announcement', ask('ann', 'question', 'sam', { everyone: true }), []],
    ['a status', ask('ann', 'status', 'sam'), []],
    ['the owner\'s own', ask('sam', 'question', 'sam'), []],
    ['a question to another', ask('ann', 'question', 'bo'), []],
    ['a question that names nobody', msg(5, 'ann', { kind: 'question' }), []],
  ])('starts with nothing under it, and knows whom %s waits for', (_n, m, waitsFor) => {
    expect(roots.newRoot(m, 'sam')).toMatchObject({ replies: 0, lastReplyAt: null, repliers: [], waitsFor });
  });

  it('counts a reply, puts its writer first, and lets the owner\'s answer take the wait away', () => {
    const start: Row = { replies: 1, lastReplyAt: 1, repliers: ['bo'], waitsFor: [] };
    const asked = { ...start, ...roots.withReply(start, ask('ann', 'question', 'sam'), 'sam') };
    expect(asked).toEqual({ replies: 2, lastReplyAt: 5, repliers: ['ann', 'bo'], waitsFor: ['sam'] });
    expect(roots.withReply(asked, msg(6, 'sam'), 'sam')).toEqual({ replies: 3, lastReplyAt: 6, repliers: ['sam', 'ann', 'bo'], waitsFor: [] });
  });
});

describe('a conversation', () => {
  const list = [msg(1, 'sam'), msg(2, 'ann', { waits: true }), msg(3, 'bo'), msg(4, 'sam')];
  it.each<[string, Msg[], number | null]>([
    ['the newest that waits', list, 2],
    ['else the newest from somebody else', list.map((m) => ({ ...m, waits: false })), 3],
    ['else its first message', [list[0]!, list[3]!], 1],
    ['nobody when it is empty', [], null],
  ])('has a box that answers %s', (_n, messages, id) => {
    expect(roots.replyTarget(messages, 'sam', (m) => !!m.waits)?.id ?? null).toBe(id);
  });

  it.each<[string, number | null, number | null]>([
    ['the first message', 1, null],
    ['the one right above', 3, null],
    ['one further up', 2, 2],
    ['nothing', null, null],
  ])('says whom a reply answers only when it is not %s', (_n, inReplyTo, said) => {
    const talk = [msg(1, 'a'), msg(2, 'b', { inReplyTo: 1 }), msg(3, 'c', { inReplyTo: 2 }), msg(4, 'd', { inReplyTo })];
    expect(roots.saysTo(talk, 3)).toBe(said);
    expect(roots.saysTo(talk, 0)).toBeNull();
  });

  it.each<[string, Msg | undefined, number, boolean]>([
    ['nothing before', undefined, 0, true],
    ['the same day', msg(1, 'a', { createdAt: 0 }), 1000, false],
    ['two days on', msg(1, 'a', { createdAt: 0 }), 172_800_000, true],
  ])('draws a day line after %s', (_n, before, at, drawn) => {
    expect(roots.newDay(before, msg(2, 'b', { createdAt: at }))).toBe(drawn);
  });
});
