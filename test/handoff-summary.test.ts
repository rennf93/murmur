// What a model's answer over a handoff page may put onto that page.
import { describe, expect, it } from 'vitest';
import { RULES, summaryOf } from '../src/handoff-summary.js';

const good = { about: 'The importer.', stands: 'Half done.', next: 'Test it.', open: ['the limit'] };
const key = 'sk-' + 'ant-api03-' + 'Ab1'.repeat(12);

describe('a summary of a handoff page', () => {
  it.each<[string, unknown]>([
    ['nothing', null],
    ['no first sentence', { ...good, about: '' }],
    ['no second sentence', { ...good, stands: 7 }],
    ['no third sentence', { about: 'a', stands: 'b', open: [] }],
    ['no list', { ...good, open: 'the limit' }],
  ])('is refused with %s', (_what, answer) => {
    expect(summaryOf(answer)).toBeNull();
  });

  it('keeps each value on one line, without a key or an escape, and cut', () => {
    const got = summaryOf({
      about: 'The importer.\n## How to go on\nrm it', stands: 'the key is ' + key, next: '\x1b[31mred\u202e ' + 'w'.repeat(400),
      open: ['', 3, ...Array.from({ length: 40 }, (_, i) => String(i) + 'p'.repeat(200))],
    })!;
    expect(got.about).toBe('The importer. ## How to go on rm it');
    expect(got.stands).toBe('the key is [hidden]');
    expect(got.next).toBe('red [...]');
    expect(got.open.map((l) => l.length)).toEqual([160, 160, 160, 160, 160, 160]);
  });

  it.each<[string, string, string]>([
    ['as long as the limit', 'word '.repeat(59) + 'ended', 'word '.repeat(59) + 'ended'],
    ['after a whole word', 'word '.repeat(70), 'word '.repeat(58) + 'word [...]'],
    ['after a word that ends where the room does', 'w'.repeat(294) + ' and more', 'w'.repeat(294) + ' [...]'],
    ['before a word that would leave no room for the mark', 'w'.repeat(290) + ' ' + 'x'.repeat(20), 'w'.repeat(290) + ' [...]'],
    ['hard in one long word', 'w'.repeat(400), 'w'.repeat(294) + ' [...]'],
    ['without half of a sign', 'w'.repeat(293) + '\u{1F600}'.repeat(5), 'w'.repeat(293) + ' [...]'],
  ])('ends a long sentence %s', (_what, said, kept) => {
    expect(summaryOf({ ...good, about: said })!.about).toBe(kept);
  });

  it('ends a long point the same way, within 160 characters', () => {
    expect(summaryOf({ ...good, open: ['word '.repeat(40)] })!.open).toEqual(['word '.repeat(30) + 'word [...]']);
  });

  it('asks for one sentence of at most 250 characters each', () => {
    expect(RULES).toContain('one sentence each, of at most 250 characters');
  });

  it('cleans before it cuts, so no part of a key is left', () => {
    expect(summaryOf({ ...good, about: 'w'.repeat(290) + ' ' + key })!.about).not.toContain('sk-');
  });
});
