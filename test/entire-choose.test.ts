// On a list made by hand. The rest of listed, carryOut and turnOff is covered through the terminal and the dashboard.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { carryOut, foldersOf, planOf, saysOf } from '../src/entire-choose.js';
import type { Listed, Offer, Plan } from '../src/entire-choose.js';
import type { PeerStatus } from '../src/protocol.js';

const offer = (shared: string, over: Partial<Offer> = {}, settings: 'project' | 'local' | null = null): Offer => ({
  repo: { dir: '/w/' + shared, shared, name: shared, enabled: false, settings, goesTo: null, upload: 'automatic', hooksDir: '', hooksOutside: false, hooked: true, recorder: null, empty: false },
  before: undefined, ours: false, asIs: false, place: 'here', whole: false, ...over,
});
const kept = { dir: '/w/kept', shared: 'kept', name: 'kept', place: 'private' as const, since: 1, remote: 'github:acme/notes' };
const offers = [
  offer('new'),
  offer('other', { asIs: true, place: 'as-is' }, 'project'),
  offer('kept', { before: kept, ours: true, place: 'private', remote: kept.remote }, 'local'),
];
const list: Listed = {
  before: {
    mode: 'record', repos: [kept, { ...kept, shared: 'gone', name: 'old one' }], folders: [], limitMb: 100,
    changes: ['kept', 'gone', 'lost', null].map((repo) => ({ repo, file: 'f', had: null, left: null })),
  },
  found: { version: '0.14.1', recentEnough: true, user: false, repos: offers.map((o) => o.repo) },
  records: false,
  above: [{ folder: '/w', repos: [offers[0]!.repo, offers[2]!.repo], picked: false }],
  repos: offers,
};

const answer = (over: object = {}): object => ({ mode: 'record', folders: [], repos: [{ shared: 'kept' }], ...over });
const one = (entry: object, over: object = {}): object => answer({ repos: [{ shared: 'new', ...entry }], ...over });
const NO = 'not an answer to that question';
const OTHER = 'other: Entire was set up there by somebody else; close this window and open it again';
const NAME = 'new: name the repository as github:owner/name or gitlab:owner/name';

describe('saysOf', () => {
  it.each<[string, 'here' | 'code' | undefined, 'automatic' | 'manual', string]>([
    ['stay where murmur uploads nothing', 'here', 'manual', 'checkpoints stay on this computer, upload manual'],
    ['go where Entire itself still uploads', 'here', 'automatic', 'checkpoints go to acme/new, upload automatic'],
    ['go to the picked place', 'code', 'manual', 'checkpoints go to acme/new, upload manual'],
    ['go where Entire says when it is not picked', undefined, 'manual', 'checkpoints go to acme/new, upload manual'],
  ])('says that checkpoints %s', (_, place, upload, said) => {
    const { repo } = offer('new', {}, 'local');
    expect(saysOf({ ...repo, enabled: true, goesTo: 'acme/new', upload }, place && { ...kept, place })).toContain(said);
  });
});

describe('foldersOf', () => {
  const peer = (cwd: string | null, lastActivityAgeMs: number | null, machine = hostname()): PeerStatus => ({ cwd, lastActivityAgeMs, machine }) as PeerStatus;
  const peers = [peer('/once', 5), peer('/most', 50), peer('/most', 5), peer('/never', null), peer(null, 5), peer('/elsewhere', 5, 'other')];

  it.each<[string, number | undefined, string[]]>([
    ['of all sessions here', undefined, ['/most', '/once', '/never']],
    ['of the ones active since', 10, ['/once', '/most']],
  ])('gives the folders %s, the one with the most of them first', (_, within, folders) => {
    expect(foldersOf(peers, within)).toEqual(folders);
  });
});

describe('planOf', () => {
  it.each<[string, unknown, string]>([
    ['nothing at all', null, NO],
    ['a mode that is none', answer({ mode: 'off' }), 'not a choice: off'],
    ['a mode that is no text', answer({ mode: 1 }), NO],
    ['no folders', answer({ folders: undefined }), NO],
    ['a folder that is no text', answer({ folders: [1] }), NO],
    ['no repositories', answer({ repos: 'new' }), NO],
    ['an entry without a name', answer({ repos: [null] }), NO],
    ['a repository that is not in the list', answer({ repos: [{ shared: '/etc' }] }), 'not a choice: /etc'],
    ['a folder that is not in the list', answer({ folders: ['/etc'] }), 'not a choice: /etc'],
    ['nothing picked', answer({ repos: [] }), 'pick at least one repository'],
    ['a place that is none', one({ place: 'public' }), NO],
    ['as-is where it is not set up', one({ place: 'as-is' }), NO],
    ['another place where it is set up', answer({ repos: [{ shared: 'other', place: 'here' }] }), OTHER],
    ['the whole project where it is set up', answer({ repos: [{ shared: 'other', whole: true }] }), OTHER],
    ['private without a repository', one({ place: 'private' }), NAME],
    ['a repository that is no address', one({ place: 'private', remote: 'acme/hidden' }), NAME],
    ['a remote that is no text', one({ place: 'private', remote: ['github:acme/hidden'] }), NAME],
    ['a remote that was emptied', answer({ repos: [{ shared: 'kept', place: 'private', remote: '' }] }), 'kept' + NAME.slice(3)],
    ['whole that is neither yes nor no', one({ whole: 'yes' }), NO],
    ['words that are no list', one({}, { words: 'Zebra' }), NO],
    ['a word that is too short', one({}, { words: ['ab'] }), 'a word needs at least 3 characters'],
    ['a word with spaces around it', one({}, { words: [' Zebra'] }), 'a word has no spaces around it'],
  ])('refuses %s', (_name, given, reason) => {
    expect(planOf(list, given)).toEqual({ reason });
  });

  const TOOK = ['old one: murmur takes its setup back', 'lost: murmur takes its setup back'];
  const POLICY = ", the manual upload policy and Entire's Git hooks";
  const LOCAL = '.entire/settings.local.json, .entire/ in .git/info/exclude' + POLICY;
  const WHOLE = '.claude/settings.json, .entire/settings.json, .entire/.gitignore and .entire/settings.local.json' + POLICY;
  const WORDS = " words of yours into Entire's settings of your user";

  it.each<[string, object, string[]]>([
    ['keeps what there is for Enter', answer(), [...TOOK, 'kept: stays as it is']],
    ['takes back first for another place', answer({ repos: [{ shared: 'kept', place: 'code' }] }), [...TOOK, 'kept: murmur takes its setup back first, then writes ' + LOCAL]],
    ['writes into a new one', one({}), ['kept: murmur takes its setup back', ...TOOK, 'new: ' + LOCAL]],
    ['names the files for the whole project', one({ whole: true }, { words: ['Zebra', 'Lamp'] }), ['kept: murmur takes its setup back', ...TOOK, 'new: ' + WHOLE, '2' + WORDS]],
    ['writes nothing where another set it up', answer({ repos: [{ shared: 'kept' }, { shared: 'other' }], words: [] }), [...TOOK, 'kept: stays as it is', 'other: nothing is written there', '0' + WORDS]],
    ['takes the repositories of a folder with it, each once', answer({ folders: ['/w'] }), [...TOOK, 'kept: stays as it is', 'new: ' + LOCAL]],
    ['counts one word as one', answer({ words: ['Zebra'] }), [...TOOK, 'kept: stays as it is', "1 word of yours into Entire's settings of your user"]],
    ['writes nothing for compare, whatever else is said', answer({ mode: 'compare', repos: [{ shared: 'kept', place: 'x' }], words: ['a'] }), TOOK],
  ])('%s', (_name, given, writes) => {
    expect((planOf(list, given) as Plan).writes).toEqual(writes);
  });
});

describe('carryOut', () => {
  it('changes nothing when the setup is another one than when the questions were asked', async () => {
    const home = mkdtempSync(join(tmpdir(), 'murmur-choose-'));
    try {
      expect(await carryOut(home, planOf(list, answer()) as Plan)).toEqual({ reason: 'the setup changed in the meantime; start again' });
      expect(readdirSync(home)).toEqual([]);
    } finally {
      rmSync(home, { recursive: true });
    }
  });
});
