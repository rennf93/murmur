import { describe, expect, it } from 'vitest';

// What the pages say about a group: what is open in it, and who could join it.
interface Peer { handle: string; presence: string; cwd?: string | null; machine?: string | null; isOwner?: boolean; archived?: boolean }
interface Facts {
  unsettled: (g: { waiting?: number; unanswered?: number }) => { n: number; word: string; label: string };
  addable: (peers: Peer[], groups: Array<{ members: string[] }>, members: string[]) => Peer[];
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
