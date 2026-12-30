import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parseAst } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The shape of the page's code: what imports what, and how big a piece may get.
const DIR = new URL('../dashboard/', import.meta.url);
interface Node { type: string; start: number; end: number; [field: string]: unknown }

function nodes(node: Node): Node[] {
  const kids = Object.values(node).flat().filter((v): v is Node => typeof (v as Node | null)?.type === 'string');
  return [node, ...kids.flatMap(nodes)];
}

/** What a node changes: an assignment's target, or what a mutating call is made on. */
function written(node: Node): Node | undefined {
  const { type, operator, left, argument, callee } = node as Node & { operator?: string; left?: Node; argument?: Node; callee?: Node & { object?: Node & { name?: string }; property?: { name?: string } } };
  if (type === 'AssignmentExpression') {
    return left;
  }
  if (type === 'UpdateExpression' || operator === 'delete') {
    return argument;
  }
  if (type !== 'CallExpression' || !callee?.object) {
    return undefined;
  }
  if (callee.object.name === 'Object' && callee.property?.name === 'assign') {
    return (node as Node & { arguments: Node[] }).arguments[0];
  }
  return /^(set|add|delete|clear|push|pop|shift|unshift|splice|sort|reverse|fill)$/.test(callee.property?.name ?? '') ? callee.object : undefined;
}

/** Whether it is state, or a property of it. A call on the way makes a copy, and ends the search. */
// What the browser brings; anything else a module names is its own or imported.
const GLOBALS = new Set([...Object.getOwnPropertyNames(globalThis), 'window', 'document', 'location', 'history', 'localStorage', 'sessionStorage',
  'addEventListener', 'removeEventListener', 'dispatchEvent', 'MouseEvent', 'matchMedia', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  'innerWidth', 'innerHeight', 'getSelection', 'open', 'Node', 'Element', 'HTMLElement', 'DocumentFragment', 'EventSource', 'ResizeObserver',
  'IntersectionObserver', 'MutationObserver', 'CSS', 'scrollTo', 'Image', 'createImageBitmap', 'XMLSerializer',
  // theme.js, a plain script every page loads first.
  'root', 'mqDark',
  // A worker's own name for its window.
  'self']);

/** Names a module uses and neither declares nor imports. Coarse on purpose: a name declared anywhere in the file counts. */
function unknownNames(all: Node[]): string[] {
  const declared = new Set<unknown>();
  const notUses = new Set<unknown>();
  const declare = (p: unknown): void => {
    if (p !== null && typeof p === 'object') {
      for (const n of nodes(p as Node)) {
        if (n.type === 'Identifier') declared.add(n.name);
      }
    }
  };
  for (const n of all) {
    if (n.type === 'VariableDeclarator' || n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ClassDeclaration') declare(n.id);
    if (/Function/.test(n.type)) (n.params as unknown[]).forEach(declare);
    if (n.type === 'CatchClause') declare(n.param);
    if (/^Import.*Specifier$/.test(n.type)) declare(n.local);
    if (n.type === 'MemberExpression' && n.computed !== true) notUses.add(n.property);
    if (/^(Property|MethodDefinition|PropertyDefinition)$/.test(n.type) && n.computed !== true && n.shorthand !== true) notUses.add(n.key);
    if (n.type === 'ImportSpecifier') notUses.add(n.imported);
    if (n.type === 'ExportSpecifier') notUses.add(n.exported);
    if (/^(LabeledStatement|BreakStatement|ContinueStatement)$/.test(n.type)) notUses.add(n.label);
  }
  const used = all.filter((n) => n.type === 'Identifier' && !notUses.has(n)).map((n) => n.name as string);
  return [...new Set(used)].filter((name) => !declared.has(name) && !GLOBALS.has(name));
}

function ofState(node: Node | undefined): boolean {
  let at = node as (Node & { name?: string; object?: Node }) | undefined;
  while (at?.type === 'MemberExpression') {
    at = at.object;
  }
  return at?.type === 'Identifier' && at.name === 'state';
}

/** The data and what changes it. */
const WRITERS = ['state.js', 'store.js'];

const files = (readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('.js')).sort();
const code = new Map(files.map((file) => {
  const text = readFileSync(new URL(file, DIR), 'utf8');
  const all = nodes(parseAst(text) as unknown as Node);
  const line = (at: number): number => text.slice(0, at).split('\n').length;
  const sources = (types: RegExp): string[] => all
    .filter((n) => types.test(n.type) && n.source)
    .map((n) => posix.join(posix.dirname(file), (n.source as { value: string }).value));
  const imports = sources(/^(Import|Export).*Declaration$/);
  // import(): fetched when it is asked for, so no page's preload list names it.
  const later = sources(/^ImportExpression$/);
  const long = all
    .filter((n) => /Function/.test(n.type) && line(n.end) - line(n.start) >= 60)
    .map((n) => 'line ' + String(line(n.start)));
  const writes = all
    .filter((n) => ofState(written(n)))
    .map((n) => 'line ' + String(line(n.start)));
  // A string or a regular expression too long for a line stays whole.
  const whole = new Set(all.filter((n) => n.type === 'Literal' && n.end - n.start > 120).map((n) => line(n.start)));
  return [file, { lines: text.split('\n'), imports, later, long, writes, whole, unknown: unknownNames(all) }] as const;
}));

/** The first way from `file` back to itself, or null. */
function cycle(file: string, path: string[] = [], seen = new Set<string>()): string[] | null {
  const at = code.get(path.at(-1) ?? file);
  for (const next of [...at?.imports ?? [], ...at?.later ?? []]) {
    if (next === file) {
      return [file, ...path, file];
    }
    if (!seen.has(next)) {
      seen.add(next);
      const found = cycle(file, [...path, next], seen);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

describe('dashboard redraws', () => {
  it('reach whoever draws the part, in the order they registered, and nobody is fine', async () => {
    const { onRedraw, redraw } = await import(new URL('state.js', DIR).href) as {
      onRedraw: (part: string, fn: (value: string) => void) => void;
      redraw: (part: string, value: string) => void;
    };
    const seen: string[] = [];
    redraw('nobody', 'a');
    onRedraw('foot', (value) => seen.push('first ' + value));
    onRedraw('foot', (value) => seen.push('second ' + value));
    redraw('foot', 'b');
    expect(seen).toEqual(['first b', 'second b']);
  });
});

describe('dashboard pages under traffic', () => {
  // Status and groups come from the page's own load() where a round leaves them out.
  it.each(['overview', 'health', 'usage', 'session', 'sessions', 'groups', 'group'])('%s paces its rounds and keeps the rail counted', (page) => {
    const text = readFileSync(new URL('pages/' + page + '.js', DIR), 'utf8');
    expect(text).toMatch(/every: 4000,/);
    const asks = /asks: \[([^\]]*)\]/.exec(text)![1]!;
    expect(asks).toContain("'inbox'");
    if (!asks.includes("'status'")) expect(text).toMatch(/await load\(/);
  });
});

describe('dashboard rounds under traffic', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const store = async (page: { every?: number; asks?: string[] }): Promise<{ streamRound: () => void; roundRanLately: () => boolean; asked: string[] }> => {
    vi.useFakeTimers({ now: 1_000_000 });
    const asked: string[] = [];
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    vi.stubGlobal('document', { hidden: true, querySelector: () => null, documentElement: { dataset: {} } });
    vi.stubGlobal('location', { pathname: '/', href: 'http://x/' });
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url.replace(/^.*api\/|\?.*$/g, ''));
      return Promise.reject(new Error('away'));
    });
    // Builds its toast box as it loads, and no round says anything.
    vi.doMock(new URL('windows.js', DIR).pathname, () => ({ toast: () => {} }));
    const loaded = await import(new URL('store.js', DIR).href) as { streamRound: () => void; roundRanLately: () => boolean; setRound: (p: object) => void };
    loaded.setRound(page);
    return { streamRound: () => loaded.streamRound(), roundRanLately: loaded.roundRanLately, asked };
  };

  it('asks only for what the page shows, at once and then once at the end of its `every`', async () => {
    const { streamRound, roundRanLately, asked } = await store({ every: 4000, asks: ['status', 'inbox'] });
    streamRound();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['status', 'inbox']);
    for (let i = 0; i < 9; i += 1) {
      await vi.advanceTimersByTimeAsync(330);
      streamRound();
    }
    expect(asked).toHaveLength(2);
    expect(roundRanLately()).toBe(true);
    await vi.advanceTimersByTimeAsync(4000 - 9 * 330);
    expect(asked).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(4000);
    expect(asked).toHaveLength(4);
    expect(roundRanLately()).toBe(false);
  });

  it('is 500 ms after the last message, with everything, on a page that says nothing', async () => {
    const { streamRound, roundRanLately, asked } = await store({});
    streamRound();
    await vi.advanceTimersByTimeAsync(499);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toEqual(['status', 'threads', 'inbox', 'groups', 'pins']);
    expect(roundRanLately()).toBe(false);
  });
});

describe('dashboard pacing', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ['answers', () => Promise.resolve()],
    ['fails', () => Promise.reject(new Error('away'))],
  ])('loads again when nothing else has for that long, also after a load that %s', async (_, answer) => {
    vi.useFakeTimers();
    const load = vi.fn(answer);
    const { notOlderThan } = await import(new URL('pace.js', DIR).href) as { notOlderThan: (ms: number, fn: () => Promise<unknown>) => () => void };
    const loaded = notOlderThan(9_500, load);
    loaded();
    await vi.advanceTimersByTimeAsync(9_000);
    loaded();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_500);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('dashboard modules', () => {
  it.each(files)('%s imports files that exist', (file) => {
    const { imports, later } = code.get(file)!;
    expect([...imports, ...later].filter((to) => !code.has(to))).toEqual([]);
  });

  it.each(files)('%s declares or imports every name it uses', (file) => {
    expect(code.get(file)!.unknown).toEqual([]);
  });

  it.each(files)('%s is in no import cycle', (file) => {
    expect(cycle(file)).toBeNull();
  });

  it.each(files)('%s imports no page: a document loads its own', (file) => {
    expect(code.get(file)?.imports.filter((to) => to.startsWith('pages/'))).toEqual([]);
  });

  it.each(files)('%s stays under 500 lines, 60 to a function, 160 characters to a line', (file) => {
    const { lines, long, whole } = code.get(file) as { lines: string[]; long: string[]; whole: Set<number> };
    expect(lines.length).toBeLessThanOrEqual(501);
    expect(long).toEqual([]);
    expect(lines.flatMap((text, i) => (text.length > 160 && !whole.has(i + 1) ? ['line ' + String(i + 1)] : []))).toEqual([]);
  });

  it.each(files.filter((f) => !WRITERS.includes(f)))('%s changes no shared data itself: store.js does', (file) => {
    expect(code.get(file)?.writes).toEqual([]);
  });
});

/** Everything `file` imports, through all levels. */
function needs(file: string, seen = new Set<string>()): Set<string> {
  for (const next of code.get(file)?.imports ?? []) {
    if (!seen.has(next)) {
      seen.add(next);
      needs(next, seen);
    }
  }
  return seen;
}

describe('dashboard preload lists', () => {
  it.each(files.filter((f) => f.startsWith('pages/')))('the piece of %s names what it imports, once each', (file) => {
    const html = readFileSync(new URL(file.replace(/js$/, 'html'), DIR), 'utf8');
    const listed = [...html.matchAll(/<link rel="modulepreload" href="%ROOT%([^"]+)">/g)].map((m) => m[1] as string);
    const wanted = [...needs(file)];
    const line = (to: string): string => '<link rel="modulepreload" href="%ROOT%' + to + '">';
    expect({
      missing: wanted.filter((to) => !listed.includes(to)).map(line),
      tooMuch: listed.filter((to, i) => !wanted.includes(to) || listed.indexOf(to) !== i).map(line),
    }).toEqual({ missing: [], tooMuch: [] });
  });
});

describe('dashboard addresses', () => {
  const others = (readdirSync(DIR, { recursive: true }) as string[]).filter((f) => /\.(?:js|html|css|svg)$/.test(f) && f !== 'links.js').sort();

  it.each(others)('%s names no address of a page: links.js does', (file) => {
    const found = readFileSync(new URL(file, DIR), 'utf8').split('\n')
      .flatMap((text, i) => (/['"`](?:#\/|\/(?:chat|group|session|settings))/.test(text) ? ['line ' + String(i + 1) + ': ' + text.trim()] : []));
    expect(found).toEqual([]);
  });
});

/** Every `title` a browser would show as its own tooltip: an attribute given to h() or svg(), one set on an element, an SVG title. */
function nativeTitles(code: string): string[] {
  const found: string[] = [];
  for (const node of nodes(parseAst(code) as unknown as Node)) {
    const { type, callee, left } = node as Node & { callee?: Node & { name?: string; property?: { name?: string } }; left?: Node & { object?: Node & { name?: string }; property?: { name?: string } } };
    const args = (node as Node & { arguments?: Array<Node & { value?: unknown; properties?: Array<Node & { key?: { name?: string; value?: unknown } }> }> }).arguments ?? [];
    const builds = type === 'CallExpression' && (callee?.name === 'h' || callee?.name === 'svg');
    const titled = builds && args[1]?.properties?.some((p) => (p.key?.name ?? p.key?.value) === 'title');
    const shape = builds && args[0]?.value === 'title';
    const set = type === 'CallExpression' && callee?.property?.name === 'setAttribute' && args[0]?.value === 'title';
    const assigned = type === 'AssignmentExpression' && left?.property?.name === 'title' && left.object?.name !== 'document';
    if (titled || shape || set || assigned) found.push(code.slice(node.start, node.end).split('\n')[0]!);
  }
  return found;
}

describe('one tooltip, no native one', () => {
  it.each([
    ['an attribute', "h('a', { title: 'x' })"], ['an SVG title', "svg('title', {})"], ['a property', "n.title = 'x';"], ['setAttribute', "n.setAttribute('title', 'x');"],
  ])('is told by %s', (_n, code) => { expect(nativeTitles(code)).toHaveLength(1); });

  it('leaves the title of the document and of a plain object alone', () => {
    expect(nativeTitles("document.title = 'x'; const item = { title: 'x' }; h('a', { tip: item.title });")).toEqual([]);
  });

  const files = readdirSync(DIR, { recursive: true }).map(String).filter((f) => /\.(js|html)$/.test(f));

  it.each(files)('has none in %s', (file) => {
    const text = readFileSync(new URL(file, DIR), 'utf8');
    expect(file.endsWith('.js') ? nativeTitles(text) : text.match(/<[^>]*\stitle=[^>]*>/g) ?? []).toEqual([]);
  });
});

describe('the keys', () => {
  const read = (file: string): string => readFileSync(new URL(file, DIR), 'utf8');

  it.each([['KEY', ['keys.js']], ['GO', ['keys.js', 'jump.js']]] as const)('of %s each have a handler', async (name, handlers) => {
    const table = await import(new URL('keymap.js', DIR).href) as Record<string, Record<string, string>>;
    const code = handlers.map(read).join('\n');
    // KEY.go is handled by being waited for; GO names the places, which the handlers look up in the table.
    const unhandled = Object.keys(table[name]!).filter((k) => !new RegExp(name + '\\.' + k + '\\b').test(code));
    expect(unhandled).toEqual([]);
  });

  it.each([['withKey', 'a', 'Do it (a)'], ['withKey', 'E', 'Do it (Shift\u00a0E)'], ['withGo', 'u', 'Do it (g\u00a0u)']])(
    'stay on one line in %s(%s)', async (name, key, said) => {
      const keymap = await import(new URL('keymap.js', DIR).href) as Record<string, (text: string, key: string) => string>;
      expect(keymap[name]!('Do it', key)).toBe(said);
    });
});
