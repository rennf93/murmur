import { describe, expect, it } from 'vitest';

// What the pages say about a group: what is open in it, who could join it, where a thread belongs and what a button presets.
interface Peer { handle: string; presence: string; cwd?: string | null; machine?: string | null; isOwner?: boolean; archived?: boolean }
interface Facts {
  unsettled: (g: { waiting?: number; unanswered?: number }) => { n: number; word: string; label: string };
  addable: (peers: Peer[], groups: Array<{ members: string[] }>, members: string[]) => Peer[];
  composerPreset: (newThread?: boolean) => object;
  headGroups: (own: string | null | undefined, sent: string[]) => { own: string | null | undefined; sent: string[] };
}
const facts = await import(new URL('../dashboard/group-facts.js', import.meta.url).href) as Facts;

const at = (handle: string, more: Partial<Peer> = {}): Peer => ({ handle, presence: 'idle', cwd: '/shop', machine: 'mini', ...more });

describe('what a group has open', () => {
  it.each([
    ['the threads that wait', { waiting: 3, unanswered: 1 }, { n: 3, word: 'waiting', label: 'Waiting' }],
    ['none waiting, though messages are unanswered', { waiting: 0, unanswered: 9 }, { n: 0, word: 'waiting', label: 'Waiting' }],
    ['the unanswered messages of an older broker', { unanswered: 9 }, { n: 9, word: 'unanswered', label: 'Unanswered' }],
  ])('counts %s', (_, group, expected) => {
    expect(facts.unsettled(group)).toEqual(expected);
  });
});

describe('who could join a group', () => {
  const member = at('lead', { presence: 'offline' });
  it.each([
    ['a running session in the folder of a member', at('helper'), ['helper']],
    ['no session that is gone', at('helper', { presence: 'offline' }), []],
    ['no session of another folder', at('helper', { cwd: '/site' }), []],
    ['no session of the same folder on another machine', at('helper', { machine: 'laptop' }), []],
    ['no session whose folder is unknown', at('helper', { cwd: null }), []],
    ['no session in another group', at('other'), []],
    ['no owner', at('helper', { isOwner: true }), []],
    ['no archived session', at('helper', { archived: true }), []],
  ])('offers %s', (_, peer, expected) => {
    const groups = [{ members: ['lead'] }, { members: ['other'] }];
    expect(facts.addable([member, peer], groups, ['lead']).map((p) => p.handle)).toEqual(expected);
  });
});

describe('what "New thread" and "Message group" put over a kept draft', () => {
  it.each<[string, boolean | undefined, object]>([
    ['Message group forgets the new thread and the topic it was to have', false, { newTopic: false, topic: '' }],
    ['New thread keeps the topic already typed', true, { newTopic: true }],
    ['New message leaves the draft as it was', undefined, {}],
  ])('%s', (_, newThread, preset) => {
    expect(facts.composerPreset(newThread)).toEqual(preset);
  });
});

describe('the groups the head of a thread names', () => {
  it.each<[string, string | null | undefined, string[], object]>([
    ['its own group apart from whom it was sent to', 'docs', ['api', 'docs'], { own: 'docs', sent: ['api'] }],
    ['no group of its own, though it was sent to one', null, ['api'], { own: null, sent: ['api'] }],
    ['only whom it was sent to, on a broker that knows no groups of threads', undefined, ['api'], { own: undefined, sent: ['api'] }],
  ])('%s', (_, own, sent, shown) => {
    expect(facts.headGroups(own, sent)).toEqual(shown);
  });
});
