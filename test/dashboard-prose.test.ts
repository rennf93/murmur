import { describe, expect, it } from 'vitest';

// The tree prose.js reads out of message text; what body.js draws of it, dashboard-pages.test.ts.
const { read, inline } = await import(new URL('../dashboard/prose.js', import.meta.url).href) as {
  read: (text: string, names?: Set<string> | null) => unknown[];
  inline: (text: string) => unknown[];
};
const p = (...kids: unknown[]): object => ({ type: 'p', kids });
const tag = (name: string, text = '@' + name): object => ({ type: 'tag', name, text });
const code = (text: string, info = ''): object => ({ type: 'code', info, text });
const names = new Set(['api', 'ann']);

describe('the tree of a message text', () => {
  it.each<[string, string, unknown[]]>([
    ['paragraphs, lines that end the Windows way', 'one\r\ntwo\r\n\r\nthree', [p('one\ntwo'), p('three')]],
    ['a heading', '## Plan', [{ type: 'hd', kids: ['Plan'] }]],
    ['code, bold, paths and references in a line', '`a` **b** /tmp/x, src/a.ts m12 t3.', [p(
      { type: 'code', text: 'a' }, ' ', { type: 'strong', kids: ['b'] }, ' ', { type: 'path', text: '/tmp/x' }, ', ', { type: 'path', text: 'src/a.ts' }, ' ',
      { type: 'message', id: 12, text: 'm12' }, ' ', { type: 'thread', id: 3, text: 't3' }, '.')]],
    ['numbered items with the numbers written', '3) c\n\n07. d\n  more\n- e', [
      { type: 'list', ordered: true, items: [{ value: '3', kids: ['c'] }] },
      { type: 'list', ordered: true, items: [{ value: '07', kids: ['d', '\n', 'more'] }] },
      { type: 'list', ordered: false, items: [{ kids: ['e'] }] }]],
    ['a path without the marks that end its sentence, and none where only a slash is left', 'see /tmp/x.; or /.', [
      p('see ', { type: 'path', text: '/tmp/x' }, '.; or /.')]],
    ['items of one kind in one list', '- a\n- b', [{ type: 'list', ordered: false, items: [{ kids: ['a'] }, { kids: ['b'] }] }]],
    ['all that stands after a fence', '```ts\nx\n```\n  ``` sh title\n  y\n```\n```a = 1;```', [code('x', 'ts'), code('y', 'sh title'), code('', 'a = 1;```')]],
    ['a quote with its text and its blocks', '> one\n> > two', [
      { type: 'quote', text: 'one\n> two', blocks: [p('one'), { type: 'quote', text: 'two', blocks: [p('two')] }] }]],
  ])('has %s', (_name, text, tree) => {
    expect(read(text)).toEqual(tree);
  });

  it.each<[string, string, Set<string> | null, unknown[]]>([
    ['the names handed in, team and everyone', 'hi @Ann, @api @team @everyone @bob', names,
      [p('hi ', tag('ann', '@Ann'), ', ', tag('api'), ' ', tag('team'), ' ', tag('everyone'), ' @bob')]],
    ['one in bold', '**@ann**', names, [p({ type: 'strong', kids: [tag('ann')] })]],
    ['none in code or in a quote', '`@ann`\n> @ann', names,
      [p({ type: 'code', text: '@ann' }), { type: 'quote', text: '@ann', blocks: [p('@ann')] }]],
    ['none where no names are given', '@ann @team', null, [p('@ann @team')]],
  ])('marks as tags %s', (_name, text, known, tree) => {
    expect(read(text, known)).toEqual(tree);
  });

  it('gives the pieces of one line, and no tags without names', () => {
    expect(inline('see m1 @ann')).toEqual(['see ', { type: 'message', id: 1, text: 'm1' }, ' @ann']);
  });

  it.each([
    ['thousands of quote marks', '>'.repeat(100_000)],
    ['more pieces than a call takes arguments', '- a\n  ' + 'm1 '.repeat(200_000)],
    ['a long run of dots in a path', '/a' + '.'.repeat(100_000) + 'b'],
  ])('reads %s', (_name, text) => {
    expect(read(text)).toHaveLength(1);
  });
});
