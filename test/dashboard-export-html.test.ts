import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The page export-html.js writes.
const { esc, toHtml } = await import(new URL('../dashboard/export-html.js', import.meta.url).href) as {
  esc: (v: unknown) => string;
  toHtml: (report: object) => string;
};
const AT = Date.UTC(2026, 11, 25, 9, 30);
const HOSTILE = '<script>x</script><img src=a onerror=y></style>"\'&\0';

const message = (id: number, body: string, more: object = {}): object => ({
  id, sender: 'ann', body, createdAt: AT, kind: null, verdict: null, inReplyTo: null, supersedes: null, references: [], ...more,
});
const talk = (messages: object[], more: object = {}): object => ({
  kind: 'talk', title: 'Plan', names: { ann: 'Ann', bob: 'bob' }, groups: ['api'], tags: true, subthreads: [], replaced: {},
  threads: [{ threadId: 1, name: null, group: null, state: 'open', messages }], ...more,
});
const page = (parts: object[], more: object = {}): string => toHtml({ title: 'T', madeAt: AT, zone: 'Europe/Madrid', version: '1.0', parts, ...more });
const prose = (html: string): string => /<div class="prose">(.*?)<\/div><\/article>/s.exec(html)![1] as string;

describe('the HTML of an export', () => {
  it('opens from disk without script, network or referrer, and says when it was made', () => {
    const html = page([]);
    expect(html).toContain('content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:"');
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).not.toMatch(/<script|<link|@import|url\(/);
    expect(html).toContain('Made 2026-12-25 10:30:00 +01:00 (Europe/Madrid) with murmur 1.0');
    expect(page([], { zone: undefined })).toContain('09:30:00 +00:00');
  });

  it('lets no value become an element, wherever it stands', () => {
    const html = page([
      { kind: 'sheet', title: HOSTILE, note: HOSTILE, columns: [{ name: HOSTILE, type: 'text' }], rows: [[HOSTILE]] },
      { kind: 'chart', title: HOSTILE, note: HOSTILE, svg: '<svg></svg>' },
      talk([message(1, [HOSTILE, '`' + HOSTILE + '`', '**' + HOSTILE + '**', '```' + HOSTILE, HOSTILE, '```', '> ' + HOSTILE, '- ' + HOSTILE].join('\n'),
        { sender: HOSTILE, kind: HOSTILE, verdict: HOSTILE, references: [HOSTILE], deliveries: [{ recipient: HOSTILE, state: HOSTILE }] })],
      { title: HOSTILE, names: { [HOSTILE]: HOSTILE }, threads: [{ threadId: 1, name: HOSTILE, group: HOSTILE, state: 'open', messages: [] },
        { threadId: 2, name: null, group: null, state: HOSTILE, messages: [] }], subthreads: [{ threadId: 9, title: HOSTILE }] }),
    ], { title: HOSTILE, version: HOSTILE });
    expect(html).not.toMatch(/<script|<img|<\/style>[^\n]*<\/style>|\0/i);
    expect(esc(HOSTILE)).toBe('&lt;script&gt;x&lt;/script&gt;&lt;img src=a onerror=y&gt;&lt;/style&gt;&quot;&#39;&amp;\uFFFD');
  });

  it.each<[string, string, string]>([
    ['paragraphs and headings', '## A\nb', '<p class="hd">A</p><p>b</p>'],
    ['lists with the numbers written', '3. c\n- d', '<ol><li value="3">c</li></ol><ul><li>d</li></ul>'],
    ['code with the word after the fence', '```ts\na < b\n```', '<div class="info">ts</div><pre><code>a &lt; b</code></pre>'],
    ['code without one', '```\nx\n```', '<pre><code>x</code></pre>'],
    ['a quote', '> a', '<blockquote><p>a</p></blockquote>'],
    ['code, paths and bold', '`a` **b** /tmp/x', '<p><code>a</code> <strong>b</strong> <code class="path">/tmp/x</code></p>'],
    ['live tags in bold, not as links', '@ann @api @team @zed',
      '<p><strong class="tag">@ann</strong> <strong class="tag">@api</strong> <strong class="tag">@team</strong> @zed</p>'],
    ['references into the file as links', 'm7 m8 t1 t2', '<p><a href="#m7">m7</a> m8 <a href="#t1">t1</a> t2</p>'],
    ['an address as text', 'javascript:alert(1) [x](javascript:y)', '<p>javascript:alert(1) [x](javascript:y)</p>'],
  ])('shows %s', (_name, body, html) => {
    expect(prose(page([talk([message(7, body)])]))).toBe(html);
  });

  it('marks no tag where the broker follows none', () => {
    expect(prose(page([talk([message(7, '@ann')], { tags: false })]))).toBe('<p>@ann</p>');
  });

  it('says who wrote, when, what it answers and replaces, who got it and what it points to', () => {
    const html = page([talk([
      message(1, 'a', { kind: 'decision', pinned: true }),
      message(2, 'b', { sender: 'bob', verdict: 'agree', inReplyTo: 1, supersedes: 99, references: ['r1', 'r2'],
        deliveries: [{ recipient: 'ann', state: 'replied' }] }),
    ], { replaced: { 1: 2, 2: 50 } })]);
    expect(html).toContain('<b>Ann</b> <span>ann</span> <time>2026-12-25 10:30:00 +01:00</time> <span>m1</span><span class="badge">decision</span><span class="badge">pinned</span>');
    expect(html).toContain('<b>bob</b> <time>');
    expect(html).toContain('<div class="facts"><strong>Replaced by <a href="#m2">m2</a></strong></div>');
    expect(html).toContain('<div class="facts">Answers <a href="#m1">m1</a> \u00b7 Replaces m99 \u00b7 <strong>Replaced by m50</strong> \u00b7 '
      + 'To ann (replied) \u00b7 References: r1, r2</div>');
  });

  it('marks where one part of a chain ends and names what began inside', () => {
    const part = (threadId: number, name: string | null, group: string | null): object => ({ threadId, name, group, state: 'open', messages: [] });
    const html = page([talk([], { threads: [part(1, 'First', 'api'), part(4, null, null)], subthreads: [{ threadId: 9, title: 'Side' }] })]);
    expect(html).toContain('<p class="muted" id="t1">t1 \u00b7 First \u00b7 @api \u00b7 open</p>');
    expect(html).toContain('<p class="part">Part 2: thread t4 goes on from thread t1</p>');
    expect(html).toContain('<h2>Threads that began inside it</h2><ul><li>t9 Side</li></ul>');
  });

  it('takes the name of a sender from the names alone, not from what every object has', () => {
    const html = page([talk([message(1, 'x', { sender: 'constructor' })])]);
    expect(html).toContain('<b>constructor</b> <time>');
  });

  it('says "not reported" only for tokens, a model and a client nobody reported, and leaves other cells empty', () => {
    const columns = ['New', 'From cache', 'Model', 'Client', 'Kind', 'Role', 'Conversation']
      .map((name) => ({ name, type: ['New', 'From cache', 'Conversation'].includes(name) ? 'number' : 'text' }));
    const html = page([{ kind: 'sheet', title: 'A', columns, rows: [columns.map(() => null)] }]);
    expect([...html.matchAll(/data-l="([^"]+)"><span class="muted">not reported/g)].map((m) => m[1])).toEqual(['New', 'From cache', 'Model', 'Client']);
    expect(html).toContain('<td data-l="Kind"></td><td data-l="Role"></td><td class="r" data-l="Conversation"></td>');
  });

  it.each([
    ['the same as the file\'s', 'T', 'T', ['<h1>T</h1>', '<p class="muted" id="t1">t1 \u00b7 open</p>']],
    ['its own', 'Plan', 'Side', ['<h2>Plan</h2>', 't1 \u00b7 Side \u00b7 open']],
    ['the one above it', 'Plan', 'Plan', ['<h2>Plan</h2>', '<p class="muted" id="t1">t1 \u00b7 open</p>']],
  ])('gives a title once where the heading is %s', (_n, title, name, has) => {
    const html = page([talk([], { title, threads: [{ threadId: 1, name, group: null, state: 'open', messages: [] }] })]);
    for (const part of has) expect(html).toContain(part);
    expect(html.includes('<h2>')).toBe(title !== 'T');
  });

  it('gives a table no heading of its own where the file has its title', () => {
    const table = (title: string) => ({ kind: 'sheet', title, columns: [{ name: 'A', type: 'text' }], rows: [['x']] });
    expect([...page([table('T'), table('Members')]).matchAll(/<h[12]>([^<]*)/g)].map((m) => m[1])).toEqual(['T', 'Members']);
  });

  it('holds both drawings of a chart, and one where there is one', () => {
    const html = page([{ kind: 'chart', title: 'A', svg: '<svg id="w"></svg>', narrow: '<svg id="n"></svg>' }]);
    expect(html).toContain('<figure><div class="wide"><svg id="w"></svg></div><div class="narrow"><svg id="n"></svg></div></figure>');
    expect(html).toMatch(/\.narrow\{display:none\}/);
    expect(html).toMatch(/@media screen and \(max-width:599px\)\{\.wide\{display:none\}\.narrow\{display:block\}\}/);
    expect(page([{ kind: 'chart', title: 'A', svg: '<svg></svg>' }])).toContain('<figure><svg></svg></figure>');
  });

  it('groups the digits of a number and not of an id, and names a file link after its kind', () => {
    const columns = [{ name: 'Messages', type: 'number' }, { name: 'Thread', type: 'id' }, { name: 'Page', type: 'file' }];
    const html = page([{ kind: 'sheet', title: 'A', columns, rows: [[1234567, 1234567, 'murmur-thread-1.html']] }]);
    expect(html).toContain('<td class="r" data-l="Messages">1,234,567</td><td class="r" data-l="Thread">1234567</td>'
      + '<td><a href="murmur-thread-1.html">HTML</a></td>');
    expect(html).toContain('<th class="r">Thread</th>');
  });

  it('breaks a cell inside a word only where the word is long', () => {
    const columns = [{ name: 'A', type: 'text' }, { name: 'B', type: 'text' }];
    const html = page([{ kind: 'sheet', title: 'A', columns, rows: [['offline', '/srv/a/rather/long/folder']] }]);
    expect(html).toContain('<td data-l="A">offline</td><td class="long" data-l="B">');
    expect(html).toContain('td{overflow-wrap:break-word}td.long{overflow-wrap:anywhere}');
  });

  it('gives a table of many columns more room, and makes it alone cards where that is not enough and on paper', () => {
    const wide = (length: number, title: string): object => ({
      kind: 'sheet', title, columns: Array.from({ length }, (_, i) => ({ name: 'c' + i, type: 'text' })), rows: [Array(length).fill('x')],
    });
    const html = page([wide(9, 'A'), wide(3, 'B')]);
    expect(html).toContain('<main class="broad">');
    expect(html.match(/<h2>.<\/h2><table[^>]*>/g)).toEqual(['<h2>A</h2><table class="cards">', '<h2>B</h2><table>']);
    expect(html).toContain('@media print,screen and (max-width:1199px){.cards thead');
    expect(page([wide(8, 'A')])).toMatch(/<main>[^]*<table>/);
  });

  it('writes a table: nothing reported is said, times have their zone, only its own file names are links', () => {
    const columns = [{ name: 'New', type: 'number' }, { name: 'At', type: 'time' }, { name: 'File', type: 'file' }];
    const html = page([{ kind: 'sheet', title: 'A', columns, rows: [[0, AT, 'a-1.csv'], [null, null, 'javascript:x']] },
      { kind: 'sheet', title: 'B', columns, rows: [] }]);
    expect(html).toContain('<td class="r" data-l="New">0</td><td class="t" data-l="At">2026-12-25 10:30:00 +01:00</td><td><a href="a-1.csv">CSV</a></td>');
    expect(html).toContain('<span class="muted">not reported</span>');
    expect(html).toContain('<td>javascript:x</td>');
    expect(html).toContain('<h2>B</h2><p class="muted">Nothing.</p>');
  });
});

describe('the charts in a dark HTML file', () => {
  const root = new URL('../dashboard/', import.meta.url);
  // Every color export-charts.js can paint with is a key of its dark theme.
  const names = /dark: \{([^}]+)\}/.exec(readFileSync(new URL('export-charts.js', root), 'utf8'))![1]!.match(/\w+(?=:)/g)!;
  const dark = /prefers-color-scheme:dark\)\{(.*?)\n\*\{/s.exec(page([]))![1]!;

  it.each(names)('paint c-%s with a fill of their own', (name) => {
    expect(dark).toContain('.c-' + name + '{fill:#');
  });
});

describe('the files of a message in an export', () => {
  const files = [
    { id: 1, name: '<b>.png', type: 'image/png', size: 2048 }, { id: 2, name: 'a.pdf', type: 'application/pdf', size: 12 },
    { id: 3, name: 'n.txt', type: 'text/plain', size: 3 * 1024 * 1024 }, { id: 4, name: 'z', type: 'application/zip', size: 1 },
  ];

  it('are named with type and size', () => {
    expect(page([talk([message(1, 'a', { files })])])).toContain('Files: &lt;b&gt;.png (picture, 2 KB), a.pdf (PDF, 12 B), n.txt (text, 3 MB), z (file, 1 B)');
  });
});
