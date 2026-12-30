import { describe, expect, it } from 'vitest';

// What the Entire page says about memories.
const lib = await import(new URL('../dashboard/entire-memories.js', import.meta.url).href) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const memory = (more: object = {}): Record<string, unknown> =>
  ({ id: 'fact:1', repo: 'ada/harbor', text: 'Tides are UTC.', status: 'active', kept: false, here: true, online: true, ...more });
const answer = (more: object = {}, value: object = {}): Record<string, unknown> => ({ at: 2, asking: false, value: { memory: memory(more), unsure: [], ...value } });

describe('a memory row', () => {
  it.each<[string, object, string, string | null, string[]]>([
    ['one in both places', {}, 'here and online', null, ['online', 'here']],
    ['one only online', { here: false, status: 'superseded' }, 'online', 'Replaced', ['online']],
    ['one only here', { online: false, status: 'retracted' }, 'here', 'Retracted', ['here']],
    ['one retracted online that is still used here', { status: 'retracted', stillHere: true }, 'here and online', 'Retracted online', ['online', 'here']],
    ['one replaced online that is still used here', { status: 'superseded', stillHere: true }, 'here and online', 'Replaced online', ['online', 'here']],
  ])('says where it is and its one label: %s', (_what, more, place, label, at) => {
    expect([lib.placeSays(memory(more)), lib.labelOf(memory(more)), lib.placesOf(memory(more))]).toEqual([place, label, at]);
    expect(lib.shortRepo('ada/harbor') + ' ' + lib.keyOfMemory(memory())).toBe('harbor ada/harbor/fact:1');
  });

  const note = 'Could not look everywhere it may be. Refresh before you change it.';
  it.each<[string, unknown, boolean, object]>([
    ['online and not kept', answer(), true, { buttons: ['keep', 'replace', 'retract'] }],
    ['kept already', answer({ kept: true }), true, { buttons: ['replace', 'retract'] }],
    ['only here', answer({ online: false }), true, { buttons: ['replace', 'retract'] }],
    ['not active', answer({ status: 'retracted' }), true, { buttons: [] }],
    ['retracted online and still used here', answer({ status: 'retracted', stillHere: true }), true, { buttons: ['retractHere'] }],
    ['replaced online and still used here', answer({ status: 'superseded', stillHere: true }), true, { buttons: [] }],
    ['written anew here, the old one still active', answer({ online: false, rewritten: true }), true, { buttons: ['retractOld'] }],
    ['a half that is open where not everything could be asked', answer({ status: 'retracted', stillHere: true }, { unsure: ['online'] }), true, { buttons: [], note: 'Could not look everywhere it may be. Refresh before you change it.', link: true }],
    ['a review that may not', answer(), false, { buttons: [] }],
    ['not opened yet', undefined, true, { buttons: [] }],
    ['still asking', { ...answer(), asking: true }, true, { buttons: [] }],
    ['not looked at online', answer({}, { unsure: ['online'] }), true, { buttons: [], note, link: true }],
    ['not looked at here', answer({}, { unsure: ['here'] }), true, { buttons: [], note, link: false }],
    ['never asked online', answer({}, { unsure: ['here', 'online'], noEgress: true }), true, { buttons: [], note: 'Change it on Entire.', link: true }],
    ['not looked at here, and never asked online', answer({ online: false }, { unsure: ['here'], noEgress: true }), true, { buttons: [], note, link: false }],
  ])('has the buttons the answer allows: %s', (_what, asked, may, expected) => {
    expect(lib.buttonsOf(asked, may)).toEqual(expected);
  });

  it('says where it could not look', () => {
    expect(lib.unsureSays({ unsure: ['online', 'here'] })).toEqual(['Could not look online.', 'Could not look on this computer.']);
    expect(lib.unsureSays({ unsure: ['online'], noEgress: true })).toEqual(['Entire is not asked on this computer: ENTIRE_BRAIN_NO_EGRESS is set.']);
  });
});

describe('a decision on a memory', () => {
  it('sends the places of the memory on screen, or only the one of a second half', () => {
    expect(lib.decision('keep', memory())).toEqual({ do: 'keep', repo: 'ada/harbor', id: 'fact:1', at: ['online', 'here'] });
    expect(lib.decision('replace', memory({ online: false }), 'New.')).toEqual({ do: 'replace', repo: 'ada/harbor', id: 'fact:1', at: ['here'], text: 'New.' });
    expect(lib.decision('retract', memory({ online: false })).at).toEqual(['here']);
  });

  const forGood = ' This cannot be undone. It stays readable.';
  it.each<[string, string, object, string]>([
    ['retract', 'in both places', {}, 'It is on this computer and online.' + forGood],
    ['retract', 'only online', { here: false }, 'It is online.' + forGood],
    ['retract', 'only here', { online: false }, 'It is on this computer.' + forGood],
    ['replace', 'in both places', {}, 'It is on this computer and online. This computer follows at Brain\'s next sync.'],
    ['replace', 'only online', { here: false }, 'It is online.'],
    ['replace', 'only here', { online: false }, 'It is on this computer. Brain on this computer keeps no link between the two.'],
  ])('names in its window what will be done: %s, %s', (what, _where, more, text) => {
    expect(lib.windowOf(what, memory(more))).toMatchObject({ text, danger: what === 'retract', confirmLabel: what === 'retract' ? 'Retract' : 'Replace' });
  });

  const long = 'Too long: a memory takes 16 KB at most.';
  it.each<[string, string, boolean, string]>([
    ['the same', ' Old. ', false, ''],
    ['empty', '  ', false, ''],
    ['another', 'New.', true, ''],
    ['16 KB', 'a'.repeat(16 * 1024), true, ''],
    ['one byte more, counted as UTF-8', 'é'.repeat(8 * 1024) + 'a', false, long],
  ])('takes a new text that differs and fits: %s', (_what, text, ok, says) => {
    expect(lib.newText('Old.', text)).toEqual({ ok, says });
  });

  const unanswered = { text: 'Entire has not answered. It may have done it.' };
  it.each<[string, string, unknown, unknown, object]>([
    ['kept', 'keep', { ok: true }, undefined, { text: 'Kept.' }],
    ['replaced', 'replace', { ok: true }, undefined, { text: 'Replaced.' }],
    ['retracted', 'retract', { ok: true }, undefined, { text: 'Retracted.' }],
    ['half retracted', 'retract', { ok: false, half: 'online', why: 'refused', text: 'locked' }, undefined,
      { text: 'Retracted online. On this computer it failed: locked.' }],
    ['half replaced', 'replace', { ok: false, half: 'new', why: 'refused', text: 'locked' }, undefined,
      { text: 'The new text is written. The old one could not be retracted: locked.' }],
    ['busy', 'keep', { ok: false, why: 'busy', text: 'x' }, undefined, { text: 'Another decision on it is under way. Nothing was sent.' }],
    ['unsure', 'keep', { ok: false, why: 'slow', text: 'x', unsure: true }, undefined, unanswered],
    ['refused', 'keep', { ok: false, why: 'refused', text: 'Forbidden' }, undefined, { text: 'Entire said no: Forbidden.' }],
    ['signed out', 'keep', { ok: false, why: 'signed-out', text: 'x' }, undefined, { text: 'Sign in to Entire: run this on the computer that runs murmur. entire login' }],
    ['no answer of murmur', 'keep', undefined, { status: 0, message: 'Cannot reach it.' }, unanswered],
    ['a request murmur refuses', 'keep', undefined, { status: 400, message: 'the text is too long' }, { text: 'the text is too long' }],
  ])('says what became of it: %s', (_what, what, got, error, expected) => {
    expect(lib.doneSays(what, got, error)).toEqual(expected);
  });

  it('does not name Entire for a refusal on this computer', () => {
    expect(lib.doneSays('retract', { ok: false, why: 'refused', text: 'locked' }, undefined, ['here'])).toEqual({ text: 'On this computer it failed: locked.' });
  });

  it.each<[string, boolean, unknown, boolean]>([
    ['not answered yet', false, { at: 3, asking: false }, false],
    ['no answer of the memory', true, undefined, false],
    ['still asking', true, { at: 3, asking: true }, false],
    ['the answer it was pressed on', true, { at: 2, asking: false }, false],
    ['a newer one', true, { at: 3, asking: false }, true],
  ])('opens its buttons again only with a newer answer: %s', (_what, done, asked, expected) => {
    expect(!!lib.settled({ at: 2, done }, asked)).toBe(expected);
  });
});

describe('two answers that pass each other', () => {
  it.each<[string, number | null, number | undefined, boolean]>([
    ['an older one', 1, 2, true], ['the same one', 2, 2, false], ['a newer one', 3, 2, false], ['the first', 1, undefined, false], ['nothing read yet', null, 2, false],
  ])('never replaces what is shown with %s', (_what, got, have, expected) => {
    expect(lib.older({ at: got }, have === undefined ? undefined : { at: have })).toBe(expected);
  });
});

describe('a search for memories', () => {
  it('is what the address holds', () => {
    expect(lib.queryOf({ q: ' tides ', repo: 'ada/harbor', all: '1' })).toEqual({ q: 'tides', repo: 'ada/harbor', kind: '', all: '1' });
    expect(lib.queryOf({ q: 'a'.repeat(400), all: 'x' })).toMatchObject({ q: 'a'.repeat(300), all: '' });
    expect(lib.queryOf({})).toEqual({ q: '', repo: '', kind: '', all: '' });
  });

  it.each([
    [{}, true, [], 'By repository, last commit first', 'No memories yet.'], [{}, true, [{}], 'By repository, last commit first', ''], [{}, false, [], 'By repository, last commit first', ''],
    [{ repo: 'ada/harbor' }, true, [], 'Newest', 'Nothing found.'], [{ kind: 'gotcha' }, true, [], 'By repository, last commit first', 'Nothing found.'], [{ q: 'tide' }, true, [{}], 'Found', 'Nothing found.'],
  ])('names the list of %j, Brain there: %s, failed: %j', (query, brain, failed, title, none) => {
    expect([lib.titleSays(query), lib.noneSays(query, { brain, failed })]).toEqual([title, none]);
  });

  it('names a repository short, and whole where two have the same short name', () => {
    expect(lib.namesOf(['ada/harbor', 'ada/kite', 'eve/harbor'])).toEqual(['ada/harbor', 'kite', 'eve/harbor']);
    expect([1, 16].map(lib.repositoriesSays)).toEqual(['1 repository', '16 repositories']);
  });

  const got = (at: number | null, asking = false): object => ({ got: { at, asking } });
  it.each<[string, object[], object | null]>([
    ['nothing is open', [], null],
    ['one has no answer yet', [got(2), {}], { asking: true }],
    ['one is asking', [got(2), got(3, true)], { asking: true }],
    ['all have one: the oldest', [got(3), got(2), got(null)], { at: 2, asking: false }],
    ['murmur answered none', [{ failed: new Error('gone') }], null],
  ])('says how old what is open is when %s', (_what, held, expected) => {
    expect(lib.askedOf(held)).toEqual(expected);
  });

  it('puts the rows of a repository together, however its name is written', () => {
    const rows = ['ada/harbor', 'ada/kite', 'Ada/Harbor'].map((repo, i) => ({ repo, id: i }));
    expect(lib.byRepo(rows).map((group: Array<{ id: number }>) => group.map((m) => m.id))).toEqual([[0, 2], [1]]);
  });

  it('says where the words go, and how far it looked', () => {
    expect([null, { noEgress: false }].map(lib.egressSays)).toEqual(['', 'A search sends its words to Entire, for repositories that have memories online.']);
    const both = 'Search the memories of your repositories, on this computer and online.';
    expect([null, { noEgress: false }, { noEgress: true }].map(lib.startSays)).toEqual([both, both, 'Search the memories of your repositories.']);
    expect(lib.egressSays({ noEgress: true })).toBe('Asked on this computer only: ENTIRE_BRAIN_NO_EGRESS is set.');
    expect(lib.lookedSays({ asked: { here: 48, online: 1 }, noEgress: false }, false)).toBe('48 repositories here and 1 online');
    expect(lib.lookedSays({ asked: { here: 1, online: 0 }, noEgress: true }, false)).toBe('1 repository here');
    expect(lib.lookedSays({ asked: { here: 1, online: 0 }, noEgress: false }, true)).toBe('Still asking.');
  });

  const here = { repo: 'ada/harbor', where: 'here', text: 'slow' };
  const online = { repo: 'ada/harbor', where: 'online', text: 'Forbidden' };
  const whole = { repo: '', where: 'online', text: 'signed out' };
  it.each<[string, object[], string | null]>([
    ['nothing', [], null],
    ['one repository twice', [here, online], '1 repository could not be asked'],
    ['two', [here, { ...online, repo: 'ada/web-app' }], '2 repositories could not be asked'],
    ['no repository', [whole], 'Not everything could be asked'],
  ])('sums up what failed: %s', (_what, failed, summary) => {
    expect(lib.failedSays(failed)?.summary ?? null).toBe(summary);
  });

  it('lists what failed', () => {
    expect(lib.failedSays([here, whole]).lines).toEqual(['ada/harbor, on this computer: slow', 'Not asked online: signed out']);
  });
});
