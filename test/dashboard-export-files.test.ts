import { describe, expect, it } from 'vitest';

// What export-files.js writes: CSV, JSON and the names of the files.
interface Sheet { kind: 'sheet'; title: string; columns: Array<{ name: string; type: string }>; rows: Array<Array<string | number | null>> }
const files = await import(new URL('../dashboard/export-files.js', import.meta.url).href) as {
  runs: (text: string) => boolean;
  iso: (ms: number, zone: string) => string;
  toCsv: (sheet: Sheet, zone?: string) => string;
  toJson: (report: object) => string;
  fileName: (what: string, ext: string, madeAt: number, zone?: string) => string;
};

const AT = Date.UTC(2026, 11, 31, 23, 30, 5, 7);
const sheet = (rows: Sheet['rows'], types: string[] = ['text']): Sheet =>
  ({ kind: 'sheet', title: 'T', columns: types.map((type, i) => ({ name: 'c' + String(i), type })), rows });

describe('a time', () => {
  it.each([
    ['UTC', AT, '2026-12-31T23:30:05.007+00:00'],
    ['Europe/Madrid', AT, '2027-01-01T00:30:05.007+01:00'],
    ['America/St_Johns', AT, '2026-12-31T20:00:05.007-03:30'],
    ['UTC', -1, '1969-12-31T23:59:59.999+00:00'],
  ])('is written as %s shows it', (zone, ms, said) => {
    expect(files.iso(ms, zone)).toBe(said);
  });
});

describe('a CSV file', () => {
  it.each<[string, string | number | null, string]>([
    ['a formula', '=HYPERLINK("x")', '"\'=HYPERLINK(""x"")"'],
    ['a plus', '+1', "'+1"],
    ['a minus', '-x', "'-x"],
    ['an at', '@x', "'@x"],
    ['a tab first', '\tx', "'\tx"],
    ['a return first', '\rx', '"\'\rx"'],
    ['a number below zero, unmarked', -5, '-5'],
    ['a comma', 'a,b', '"a,b"'],
    ['line breaks, kept', 'a\r\nb\nc', '"a\r\nb\nc"'],
    ['a NUL', 'a\0b', 'a\uFFFDb'],
    ['nothing reported', null, ''],
    ['a zero', 0, '0'],
  ])('writes %s', (_name, value, written) => {
    expect(files.toCsv(sheet([[value]]))).toBe('\uFEFFc0\r\n' + written + '\r\n');
  });

  it('writes a time with its zone, UTC when none is given, and no time as an empty cell', () => {
    expect(files.toCsv(sheet([[AT, null]], ['time', 'time']))).toBe('\uFEFFc0,c1\r\n2026-12-31T23:30:05.007+00:00,\r\n');
  });
});

describe('a JSON file', () => {
  it('has the version, the format and every time with its zone, and the texts as they are', () => {
    const talk = { kind: 'talk', threads: [{ stateAt: null, messages: [{ createdAt: AT, body: 'a\0b "createdAt": 1' }] }] };
    const out = JSON.parse(files.toJson({ title: 'x', madeAt: AT, zone: 'Europe/Madrid', version: '9.9.9', parts: [sheet([[AT, 1]], ['time', 'number']), talk] }));
    expect(out).toMatchObject({ murmur: '9.9.9', format: 1, madeAt: '2027-01-01T00:30:05.007+01:00', title: 'x' });
    expect(out.parts[0].rows).toEqual([['2027-01-01T00:30:05.007+01:00', 1]]);
    expect(out.parts[1].threads[0]).toEqual({ stateAt: null, messages: [{ createdAt: '2027-01-01T00:30:05.007+01:00', body: 'a\0b "createdAt": 1' }] });
  });

  it('holds the wide drawing of a chart only', () => {
    const out = JSON.parse(files.toJson({ title: '', madeAt: AT, version: '1', parts: [{ kind: 'chart', title: 'A', svg: '<w/>', narrow: '<n/>' }] }));
    expect(out.parts).toEqual([{ kind: 'chart', title: 'A', svg: '<w/>' }]);
  });

  it('takes UTC where no zone is given', () => {
    expect(JSON.parse(files.toJson({ title: '', madeAt: AT, version: '1', parts: [] })).madeAt).toBe('2026-12-31T23:30:05.007+00:00');
  });
});

describe('a file name', () => {
  it.each([
    ['usage Tokens per day', 'csv', 'murmur-usage-tokens-per-day-2026-12-31.csv'],
    ['session Ann/"Ünal" ..', 'html', 'murmur-session-ann-unal-2026-12-31.html'],
    ['\u05E9\u05DC\u05D5\u05DD', 'json', 'murmur-export-2026-12-31.json'],
  ])('for %j is plain', (what, ext, name) => {
    expect(files.fileName(what, ext, AT)).toBe(name);
  });

  it('is at most 80 characters and takes the day of the zone', () => {
    const name = files.fileName('a'.repeat(200), 'html', AT, 'Europe/Madrid');
    expect(name).toHaveLength(80);
    expect(name).toMatch(/^murmur-a+-2027-01-01\.html$/);
  });
});
