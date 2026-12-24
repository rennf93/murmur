import { describe, expect, it } from 'vitest';

// What the message box says and offers about the tags of a text; what a tag is, tags.test.ts.
interface Rules {
  reachOf: (text: string, ctx: object) => { added: string[]; everyone: object | null; any: boolean };
  writing: (text: string, caret: number) => { at: number; typed: string } | null;
  tagEnd: (text: string, caret: number) => number;
  takes: (name: string, after: string) => string;
  finished: (text: string, caret: number, ctx: object) => boolean;
  choices: (typed: string, ctx: object) => Array<{ name: string }>;
  asGroup: (people: string[], group: string | null, members: string[]) => string[];
}
const rules = await import(new URL('../dashboard/tags.js', import.meta.url).href) as Rules;

const peers = [
  { handle: 'owner', presence: 'online', isOwner: true }, { handle: 'ann', presence: 'idle' }, { handle: 'ben', presence: 'busy' },
  { handle: 'cam', presence: 'offline' }, { handle: 'old', presence: 'offline', archived: true }, { handle: 'A_b', presence: 'idle' },
];
const groups = [{ name: 'api', members: ['ann', 'cam', 'old'] }, { name: 'own', members: ['owner'] }];
const ctx = { peers, groups, owner: 'owner', team: 'api', people: ['ben'] };

describe('the people of a thread in the To line', () => {
  it.each<[string, string[], string | null, string[], string[]]>([
    ['the whole group is its name', ['ann', 'ben'], 'api', ['ben', 'ann'], ['@api']],
    ['a guest stays beside it', ['ann', 'cam', 'ben'], 'api', ['ann', 'ben'], ['@api', 'cam']],
    ['a part of the group stays as names, so nobody else is woken', ['ann'], 'api', ['ann', 'ben'], ['ann']],
    ['a group of one stays a name', ['ann'], 'api', ['ann'], ['ann']],
    ['no group', ['ann', 'ben'], null, [], ['ann', 'ben']],
  ])('%s', (_name, people, group, members, to) => {
    expect(rules.asGroup(people, group, members)).toEqual(to);
  });
});

describe('whom the tags bring in', () => {
  it.each<[string, string, object, string[], boolean]>([
    ['a session', 'ask @ben', {}, ['ben'], true],
    ['a group, without its archived', '@api look', {}, ['ann', 'cam'], true],
    ['the team of the thread', '@team look', {}, ['ann', 'cam'], true],
    ['nobody for a team where there is none', '@team', { team: null }, [], false],
    ['an archived session named by itself', '@old', {}, ['old'], true],
    ['a group, without who is out of the thread', '@api look', { out: ['cam'] }, ['ann'], true],
    ['who is out of the thread, named by itself', '@cam look', { out: ['cam'] }, ['cam'], true],
    ['nobody twice who is listed', '@ann @ben', { to: ['@api'] }, ['ben'], true],
    ['nothing for a name nobody has', '@nobody and @owner', {}, [], false],
    ['nothing for a group of the owner alone', '@own look', {}, [], false],
    ['an archived member of a listed group who is named', '@old too', { to: ['@api'] }, ['old'], true],
  ])('%s', (_, text, more, added, any) => {
    expect(rules.reachOf(text, { ...ctx, ...more })).toMatchObject({ added, any, everyone: null });
  });

  it.each([['push', undefined, 2], ['silent', 'silent', 0]])('counts what @everyone reaches and wakes, %s', (_, mode, wake) => {
    expect(rules.reachOf('@everyone', { ...ctx, mode }).everyone).toEqual({ now: 3, later: 1, wake });
  });
});

describe('a tag being written', () => {
  it.each<[string, string, object | null]>([
    ['after a space', 'ask @An|', { at: 4, typed: 'an' }],
    ['just begun', '@|', { at: 0, typed: '' }],
    ['before the rest of a text', 'ask @a| now', { at: 4, typed: 'a' }],
    ['not in a mail address', 'docs@a|', null],
    ['not in code', 'write `@a|`', null],
    ['not in an open block', '```\n@a|', null],
    ['not in a quoted line', 'as said:\n  > ask @a|', null],
    ['not after a space', '@ann |', null],
  ])('%s', (_, marked, found) => {
    expect(rules.writing(marked.replace('|', ''), marked.indexOf('|'))).toEqual(found);
  });
});

describe('where the tag around the caret ends', () => {
  it.each<[string, string, string]>([
    ['the rest of a written name belongs to it', 'ask @re|viewer now', 'ask @reviewer| now'],
    ['nothing after the caret', 'ask @re| now', 'ask @re| now'],
    ['punctuation does not', '@re|-v2, please', '@re-v2|, please'],
  ])('%s', (_, marked, ended) => {
    const text = marked.replace('|', '');
    expect(rules.tagEnd(text, marked.indexOf('|'))).toBe(ended.indexOf('|'));
  });
});

describe('what a taken name puts in', () => {
  it.each<[string, string, string]>([
    ['a space at the end of the text', '', '@ann '],
    ['a space before a word', 'now', '@ann '],
    ['a space before a number', '2 things', '@ann '],
    ['a space before another tag', '@bob', '@ann '],
    ['none before a space', ' now', '@ann'],
    ['none before a comma', ', ok', '@ann'],
    ['none before a bracket', ')', '@ann'],
    ['none before a new line', '\nnext', '@ann'],
  ])('%s', (_, after, text) => {
    expect(rules.takes('ann', after)).toBe(text);
  });
});

describe('a finished tag the caret only moved into', () => {
  it.each<[string, string, boolean]>([
    ['a session', '@a|nn', true], ['a group', 'see @ap|i, please', true], ['the team', '@|team', true], ['everyone', '@every|one', true],
    ['at its end', '@ann|', true], ['not a name nobody has', '@an|x', false], ['not an archived session', '@o|ld', false],
  ])('%s', (_, marked, is) => {
    expect(rules.finished(marked.replace('|', ''), marked.indexOf('|'), ctx)).toBe(is);
  });
});

describe('what the list offers', () => {
  it.each<[string, string, object, string[]]>([
    ['the team, everyone, the thread, groups, the others', '', {}, ['team', 'everyone', 'ben', 'api', 'own', 'ann', 'cam']],
    ['no team where the thread has no group', '', { team: null }, ['everyone', 'ben', 'api', 'own', 'ann', 'cam']],
    ['what matches what is typed', 'an', {}, ['ann']],
    ['the name that is what was typed first', 'ann', { peers: [{ handle: 'ann-lee', presence: 'idle' }, ...peers] }, ['ann', 'ann-lee']],
  ])('%s', (_, typed, more, names) => {
    expect(rules.choices(typed, { ...ctx, ...more }).map((c) => c.name)).toEqual(names);
  });
});
