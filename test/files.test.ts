import { existsSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanName, clearOld, downloadFile, fileLine, keyInFile, sizeText, typeOf, wordOf } from '../src/files.js';

// Invented, put together from two parts: a scanner reads this repository.
const KEY_LINE = 'pass' + 'word = ' + 'abcd'.repeat(3);

describe('what a file is', () => {
  it.each<[string, string, string, string]>([
    ['\x89PNG\r\n\x1a\n..', 'image/png', 'picture', 'latin1'],
    ['\xff\xd8\xff\xe0', 'image/jpeg', 'picture', 'latin1'],
    ['RIFF....WEBPVP8 ', 'image/webp', 'picture', 'latin1'],
    ['GIF87a', 'image/gif', 'picture', 'latin1'],
    ['GIF89a', 'image/gif', 'picture', 'latin1'],
    ['%PDF-1.7', 'application/pdf', 'PDF', 'latin1'],
    ['<html><script>1</script>', 'text/plain', 'text', 'utf8'],
    ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'text/plain', 'text', 'utf8'],
    ['a\0b', 'application/octet-stream', 'file', 'latin1'],
    ['\xc3\x28', 'application/octet-stream', 'file', 'latin1'],
  ])('%j is %s, by its first bytes', (content, type, word, encoding) => {
    expect([typeOf(Buffer.from(content, encoding as BufferEncoding)), wordOf(type)]).toEqual([type, word]);
  });

  it.each<[string, string]>([
    ['../../etc/plan.png', 'plan.png'],
    ['C:\\tmp\\plan.png', 'plan.png'],
    ['a\nb\u2028c\u0007d\u202e.txt', 'abcd.txt'],
    ['[x](y)<z>"q\'`.md', 'xyzq.md'],
    ['\uff3bfull\uff3d.txt', 'full.txt'],
    ['dir/', 'file'],
    ['..', 'file'],
    ['.', 'file'],
    ['()', 'file'],
    ['n'.repeat(200) + '.tar.gz', 'n'.repeat(117) + '.gz'],
    ['n'.repeat(200), 'n'.repeat(120)],
  ])('names %j as %j', (given, clean) => {
    expect(cleanName(given)).toBe(clean);
  });

  it.each<[number, string]>([[12, '12 B'], [312 * 1024, '312 KB'], [10 * 1024 * 1024, '10 MB'], [1024 ** 3, '1 GB']])('words %i bytes as %s', (bytes, said) => {
    expect(sizeText(bytes)).toBe(said);
  });

  it('is one line under a message', () => {
    expect(fileLine({ id: 12, name: 'plan.png', type: 'image/png', size: 312 * 1024 }, 'run murmur file f12')).toBe('[file f12 "plan.png", picture, 312 KB: run murmur file f12]');
  });

  it('is checked for a key only when it is text', () => {
    const text = 'one\ntwo\n' + KEY_LINE + '\nfour';
    expect(keyInFile(Buffer.from(text))).toBe('line 3 looks like a key, token or password');
    expect(keyInFile(Buffer.from('fine\n'.repeat(1200) + '-----BEGIN ' + 'PRIVATE KEY-----'))).toBe('line 1201 looks like a private key');
    expect(keyInFile(Buffer.from('nothing here'))).toBeNull();
    expect(keyInFile(Buffer.from('\0' + text))).toBeNull();
  });
});

describe('keeping and fetching', () => {
  it('clears only what is old, and a folder that is not there', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-files-'));
    for (const name of ['old', 'new', 'kept']) writeFileSync(join(dir, name), 'x');
    utimesSync(join(dir, 'old'), new Date(1000), new Date(1000));
    utimesSync(join(dir, 'kept'), new Date(1000), new Date(1000));
    // Listed but not there, as when another sweep has just taken it.
    symlinkSync(join(dir, 'taken'), join(dir, 'gone'));
    clearOld(dir, 2000, (name) => name !== 'kept');
    expect(['old', 'new', 'kept'].map((name) => existsSync(join(dir, name)))).toEqual([false, true, true]);
    clearOld(join(dir, 'none'), 2000, () => true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses content that is not what the broker named', async () => {
    const first = { file: { id: 3, name: 'a', type: 'text/plain', size: 1 }, sha: 'other', data: Buffer.from('x').toString('base64'), end: true };
    await expect(downloadFile({ request: () => Promise.reject(new Error('not asked')) }, first)).rejects.toThrow('f3 arrived damaged');
  });
});
