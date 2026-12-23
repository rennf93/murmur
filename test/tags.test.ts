import { describe, expect, it } from 'vitest';
import { tagsIn } from '../src/tags.js';

type Tags = (body: string) => string[];
const page = await import(new URL('../dashboard/tags.js', import.meta.url).href) as { tagsIn: Tags };

// The broker and the dashboard find the same tags.
describe.each<[string, Tags]>([['the broker', tagsIn], ['the dashboard', page.tagsIn]])('tags in a text, %s', (_, find) => {
  it.each<[string, string, string[]]>([
    ['at the start', '@api-lead look', ['api-lead']],
    ['in the middle', 'ask @api-lead now', ['api-lead']],
    ['at the end of a line', 'ask @api-lead\nthen wait', ['api-lead']],
    ['before punctuation', '@ann, @ben. @cam: (@dee) [@eli]', ['ann', 'ben', 'cam', 'dee', 'eli']],
    ['twice, once each in the order of the text', '@ben @ann @ben', ['ben', 'ann']],
    ['in upper case', '@Api-Lead', ['api-lead']],
    ['in backticks', 'write `@ann` or ``a ` @ben`` but @cam', ['cam']],
    ['in a fenced block', 'see\n```\n@ann\n```\n~~~\n@ben\n~~~\n@cam', ['cam']],
    ['in a block nobody closed', '```\n@ann', []],
    ['after one stray backtick', 'a ` and @ann', ['ann']],
    ['in a mail address', 'mail docs@ann.example', []],
    ['as a package name', 'npm i @types/node', []],
    ['in a path', 'open path/@ann', []],
    ['after a dot or a second @', '.@ann @@ben', []],
    ['with more letters than a name has', '@a_b @zoé @bob/x', []],
    ['48 characters long', '@' + 'a'.repeat(48), ['a'.repeat(48)]],
    ['49 characters long', '@' + 'a'.repeat(49), []],
    ['in a quoted line', '> @ann said\n  > so @ben did\nask @cam', ['cam']],
    ['after a > inside a line', 'a > b, @ann', ['ann']],
    ['after a quoted line opening a fence', '> ```\n@ann', ['ann']],
  ])('%s', (_name, body, found) => {
    expect(find(body)).toEqual(found);
  });
});
