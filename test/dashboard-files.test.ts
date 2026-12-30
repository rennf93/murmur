import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser } from './fixtures/dom.js';

// Files on the dashboard: what a box takes, what goes up, what a send carries, and how a message shows them.
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const PNG = '\x89PNG\r\n\x1a\n';
const MB = 1024 * 1024;
const bytes = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(text, (c) => c.charCodeAt(0));
const file = (name: string, type: string, content: string | number = 'abc'): File =>
  new File([typeof content === 'number' ? new Uint8Array(content) : bytes(content)], name, { type });
const chunk = (type: string): string => '\0\0\0\0' + type + '\0\0\0\0';
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock(new URL('../dashboard/windows.js', import.meta.url).pathname);
});

interface Item { id: number; name: string; type: string; size: number; secret?: boolean; key?: string }
interface Tray {
  node: Fake; input: Fake & { files: File[] }; button: Fake; add: (files: File[]) => Promise<unknown>;
  count: () => number; names: () => string; why: () => string; save: () => Item[]; load: (kept?: object[]) => void; remove: (id: number) => void;
}
interface Draft { body?: string; files?: Item[]; reply?: object }
interface Composer {
  attach: Tray; body: Fake; bodyErr: Fake; valid: () => boolean; send: () => Promise<void>; save: () => Draft; load: (d: Draft) => void;
}
type Listen = (e: object) => void;
type Answer = { status?: number; body?: unknown };

interface Sent { path: string; body: unknown }
/** A page with fetch, the windows and the pictures stubbed. `answer` says what the server does; by default it takes everything. */
async function browser(answer?: (path: string, sent: Sent[]) => Answer | Promise<Answer> | undefined) {
  const body = fakeBrowser();
  const global: Record<string, Listen> = {};
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), addEventListener: (type: string, fn: Listen) => { global[type] = fn; }, removeEventListener: () => {} });
  const said = { toasts: [] as string[], asked: [] as Array<{ title: string; text: string }>, yes: true, layers: [] as Array<{ node: Fake; onClose?: () => void }> };
  vi.doMock(new URL('../dashboard/windows.js', import.meta.url).pathname, () => ({
    toast: (msg: string) => { said.toasts.push(msg); }, clearDock: () => {}, closePop: () => {}, copyText: () => {}, copyBtn: () => document.createElement('button'),
    confirmDialog: async (o: { title: string; text: string }) => { said.asked.push(o); return said.yes; },
    openLayer: (node: Fake, _: unknown, onClose?: () => void) => { said.layers.push({ node, onClose }); },
    closeLayer: (node: Fake) => { const at = said.layers.findIndex((l) => l.node === node); if (at >= 0) said.layers.splice(at, 1)[0]!.onClose?.(); },
    announce: () => {}, openedPop: null, openMenu: () => {}, openPopover: () => {}, here: () => true, once: (fn: unknown) => fn, hideTip: () => {},
  }));
  const sent: Sent[] = [];
  let ids = 0;
  vi.stubGlobal('fetch', async (url: string, o: { method: string; body?: unknown }) => {
    const path = url.slice(url.indexOf('api/'));
    const given = typeof o.body === 'string' ? JSON.parse(o.body) as unknown : o.body;
    sent.push({ path, body: given });
    let got = await answer?.(path, sent);
    if (!got && path.startsWith('api/files?name=')) {
      const name = decodeURIComponent(path.slice('api/files?name='.length));
      const up = given as Blob;
      const head = new Uint8Array(await up.slice(0, 4).arrayBuffer());
      const type = head[1] === 80 ? 'image/png' : name.endsWith('.jpg') ? 'image/jpeg' : 'text/plain';
      got = { body: { file: { id: ++ids, name, type, size: up.size }, ...(name.startsWith('key') ? { secret: true } : {}) } };
    }
    got ??= { body: {} };
    const status = got.status ?? 200;
    return { ok: status === 200, status, json: async () => got.body, arrayBuffer: async () => bytes('abc').buffer };
  });
  const drawn: Array<{ width: number; height: number; type: string; filled: boolean }> = [];
  const create = document.createElement.bind(document);
  Object.assign(document, {
    createElement: (tag: string) => {
      const node = create(tag) as unknown as Fake;
      if (tag !== 'canvas') return node;
      let filled = false;
      return Object.assign(node, {
        getContext: () => ({ fillRect: () => { filled = true; }, drawImage: () => {} }),
        toBlob: (done: (b: Blob | null) => void, type: string) => {
          const width = Number(node.attrs.width);
          drawn.push({ width, height: Number(node.attrs.height), type, filled });
          done(width === 13 ? null : new Blob([bytes(type === 'image/png' ? PNG : 'jpeg')], { type }));
        },
      });
    },
  });
  // The picture's size is in its name: photo-4000x3000.jpg. One without cannot be decoded.
  vi.stubGlobal('createImageBitmap', async (f: File) => {
    const size = /(\d+)x(\d+)/.exec(f.name);
    if (!size) throw new Error('cannot decode');
    return { width: Number(size[1]), height: Number(size[2]), close: () => {} };
  });
  const { state } = await load<{ state: Record<string, unknown> }>('state.js');
  const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
  for (const id of ['view', 'toasts', 'live', 'sheetLayer']) body.append(el[id] = document.createElement('div') as unknown as Fake);
  Object.assign(el, { signin: { hidden: true } });
  state.owner = 'boss';
  const uploads = (): Sent[] => sent.filter((s) => s.path.startsWith('api/files?'));
  return { body, global, said, sent, uploads, drawn, el, state };
}

/** A page with one message box. `reply` makes it answer that. */
async function box(answer?: Parameters<typeof browser>[0], reply?: object) {
  const page = await browser(answer);
  const { makeComposer } = await load<{ makeComposer: (cfg: object) => Composer }>('box.js');
  const jobs = { done: 0, failed: [] as string[], taken: [] as Draft[] };
  const button = document.createElement('button') as unknown as Fake;
  button.dataset.tip = 'Deliver it';
  const m = makeComposer({
    button, rows: 1, threadId: 4, to: () => ['bob'], replying: () => reply ?? null,
    take: (d: Draft) => { jobs.taken.push(d); m.load({}); return { done: () => { jobs.done++; }, fail: (why: string) => { jobs.failed.push(why); m.load(d); } }; },
  });
  page.body.append(m.attach.node, m.body);
  const chips = (): string[] => m.attach.node.querySelectorAll('.tray-chip').map((c) => c.textContent);
  return { ...page, m, button, jobs, chips };
}

describe('what a box takes', () => {
  it.each<[string, number, Array<[string, string, number]>, string[], string[]]>([
    ['what fits', 0, [['a.txt', 'text/plain', 1], ['b.pdf', 'application/pdf', 10 * MB]], ['a.txt', 'b.pdf'], []],
    ['an empty one', 0, [['a.txt', 'text/plain', 0]], [], ['a.txt is empty and was left out.']],
    ['one too large', 0, [['a.zip', 'application/zip', 10 * MB + 1]], [], ['a.zip is over 10 MB, the most a file may be.']],
    ['a large photo, measured once it is redrawn', 0, [['a.heic', '', 11 * MB]], ['a.heic'], []],
    ['a large drawing, which is never redrawn', 0, [['a.svg', 'image/svg+xml', 11 * MB]], [], ['a.svg is over 10 MB, the most a file may be.']],
    ['the sixth', 4, [['a.txt', 'text/plain', 1], ['b.txt', 'text/plain', 1]], ['a.txt'], ['A message takes 5 files: b.txt was left out.']],
  ])('%s', async (_, have, files, taken, said) => {
    await browser();
    const { sortOut } = await load<{ sortOut: (have: number, files: object[]) => { take: Array<{ name: string }>; said: string[] } }>('attach.js');
    const got = sortOut(have, files.map(([name, type, size]) => ({ name, type, size })));
    expect([got.take.map((f) => f.name), got.said]).toEqual([taken, said]);
  });
});

describe('a picture before it goes up', () => {
  it.each<[string, boolean, number, number, boolean, object | null]>([
    ['a small PNG', true, 2000, 500, false, null],
    ['a small PNG with EXIF', true, 100, 50, true, { type: 'image/png', width: 100, height: 50 }],
    ['a large PNG', true, 4000, 1000, false, { type: 'image/png', width: 2000, height: 500 }],
    ['a small photo, never larger than it was', false, 800, 600, false, { type: 'image/jpeg', width: 800, height: 600 }],
    ['a large photo on its side', false, 3000, 4000, false, { type: 'image/jpeg', width: 1500, height: 2000 }],
    ['a strip', false, 9000, 1, false, { type: 'image/jpeg', width: 2000, height: 1 }],
  ])('%s', async (_, png, width, height, exif, to) => {
    await browser();
    const { redrawTo } = await load<{ redrawTo: (png: boolean, w: number, h: number, exif: boolean) => object | null }>('attach.js');
    expect(redrawTo(png, width, height, exif)).toEqual(to);
  });

  it.each<[string, File, string, object[]]>([
    ['a photo becomes a JPEG', file('a-4000x2000.heic', ''), 'a-4000x2000.jpg', [{ width: 2000, height: 1000, type: 'image/jpeg', filled: true }]],
    ['a JPEG keeps its ending', file('a-10x10.jpeg', 'image/jpeg'), 'a-10x10.jpeg', [{ width: 10, height: 10, type: 'image/jpeg', filled: true }]],
    ['a PNG with EXIF stays PNG', file('a-10x10.PNG', 'image/png', PNG + chunk('IHDR') + chunk('eXIf')), 'a-10x10.png', [{ width: 10, height: 10, type: 'image/png', filled: false }]],
    ['a small PNG is left alone', file('a-10x10.png', 'image/png', PNG + chunk('IHDR')), 'a-10x10.png', []],
    ['a GIF is never touched', file('a-9000x9.png', 'image/png', 'GIF89a'), 'a-9000x9.png', []],
    ['a drawing is a file like any other', file('a-9x9.svg', 'image/svg+xml'), 'a-9x9.svg', []],
    ['any other file', file('a.txt', 'text/plain'), 'a.txt', []],
  ])('%s', async (_, given, name, drawn) => {
    const page = await browser();
    const { prepare } = await load<{ prepare: (f: File) => Promise<{ blob: Blob; name: string; note?: string }> }>('attach.js');
    const got = await prepare(given);
    expect([got.name, got.note, page.drawn]).toEqual([name, undefined, drawn]);
    expect(got.blob === given).toBe(drawn.length === 0);
  });

  it.each([['that cannot be decoded', 'IMG.jpg'], ['that the canvas cannot make', 'a-13x13.jpg']])('one %s goes up as it is, and it is said', async (_, name) => {
    const b = await box();
    await b.m.attach.add([file(name, 'image/jpeg')]);
    expect(b.m.attach.node.textContent).toContain(name + ' could not be redrawn: it keeps what the camera wrote into it, the place included.');
    expect(b.uploads()).toHaveLength(1);
  });

  it('is not sent up when it is still over 10 MB after all', async () => {
    const b = await box();
    await b.m.attach.add([file('big.png', 'image/png', 11 * MB)]);
    // Not a PNG by its bytes and not decodable: it stays as it is, and too large.
    expect([b.uploads().length, b.chips()[0]]).toEqual([0, 'big.pngIt is over 10 MB, the most a file may be.']);
    expect(b.m.attach.node.querySelectorAll('.text-btn')).toEqual([]);
  });
});

describe('the files of a box', () => {
  it('go up at once, hold Send until they are up, and go with the text', async () => {
    let free = (): void => {};
    const b = await box((path) => (path.startsWith('api/files?') ? new Promise<undefined>((done) => { free = () => done(undefined); }) : undefined));
    b.m.body.type('See this');
    const going = b.m.attach.add([file('a.txt', 'text/plain')]);
    expect([b.chips(), b.button.disabled, b.button.dataset.tip]).toEqual([['a.txtUploading'], true, 'A file is still going up']);
    await vi.waitFor(() => expect(b.uploads()).toHaveLength(1), { interval: 1 });
    free();
    await going;
    expect([b.chips(), b.button.disabled, b.button.dataset.tip]).toEqual([['a.txt3 B'], false, 'Deliver it']);
    await b.m.send();
    expect(b.sent.at(-1)).toMatchObject({ path: 'api/send', body: { to: ['bob'], body: 'See this', files: [1], threadId: 4 } });
    expect([b.jobs.done, b.m.attach.count()]).toEqual([1, 0]);
  });

  it.each<[string, object | undefined, string, string]>([
    ['alone, under their names', undefined, '', 'a.txt, `@everyone.txt`'],
    ['as a reply with a verdict', { id: 7, sender: 'bob', verdict: 'agree' }, '', 'AGREE a.txt, `@everyone.txt`'],
    ['after the verdict word', { id: 7, sender: 'bob', verdict: 'agree' }, 'AGREE ', 'AGREE a.txt, `@everyone.txt`'],
  ])('may be sent %s', async (_, reply, typed, body) => {
    const b = await box(undefined, reply);
    b.m.body.value = typed;
    await b.m.attach.add([file('a.txt', 'text/plain'), file('@everyone.txt', 'text/plain')]);
    expect(b.m.valid()).toBe(true);
    await b.m.send();
    expect(b.sent.at(-1)).toMatchObject({ path: reply ? 'api/reply' : 'api/send', body: { body, files: [1, 2] } });
    expect(b.said.asked).toEqual([]);
  });

  it('do not stand for the choice a reply is asked for', async () => {
    const b = await box(undefined, { id: 7, sender: 'bob', verdict: 'choice' });
    await b.m.attach.add([file('a.txt', 'text/plain')]);
    expect(b.m.valid()).toBe(false);
  });

  it.each([['yes', true, 1], ['no', false, 0]])('that look like a key are asked about first: %s', async (_, yes, sends) => {
    const b = await box();
    b.said.yes = yes;
    await b.m.attach.add([file('key.txt', 'text/plain'), file('key2.txt', 'text/plain')]);
    await b.m.send();
    expect(b.said.asked).toEqual([expect.objectContaining({ text: 'key.txt, key2.txt look like they hold a key, token or password.' })]);
    expect([b.sent.filter((s) => s.path === 'api/send').length, b.m.attach.count()]).toEqual([sends, yes ? 0 : 2]);
  });

  it('say which one the broker no longer has, and keep the text', async () => {
    const b = await box((path) => (path === 'api/send' ? { status: 400, body: { error: { code: 'unknown_file', message: 'unknown file: 1' } } } : undefined));
    b.m.body.type('Both of them');
    await b.m.attach.add([file('key.txt', 'text/plain'), file('b.txt', 'text/plain')]);
    await b.m.send();
    expect(b.said.asked[0]!.text).toBe('key.txt looks like it holds a key, token or password.');
    expect(b.jobs.failed).toEqual(['key.txt is no longer on the broker and was taken off. Attach it again.']);
    expect([b.m.body.value, b.chips()]).toEqual(['Both of them', ['b.txt3 B']]);
  });

  it('leave another refusal that names no file of theirs as it is', async () => {
    const b = await box((path) => (path === 'api/send' ? { status: 400, body: { error: { code: 'unknown_file', message: 'unknown file: 99' } } } : undefined));
    await b.m.attach.add([file('a.txt', 'text/plain')]);
    await b.m.send();
    expect([b.jobs.failed, b.m.attach.count()]).toEqual([['unknown file: 99'], 1]);
  });

  it.each<[string, string, string]>([
    ['the reason', 'the files are full', 'the files are full'],
    ['what an older broker means', 'unknown message type: file-put', 'Restart the broker to use this.'],
  ])('one that fails says %s and can be tried again', async (_, message, shown) => {
    let fail = true;
    const b = await box((path) => (fail && path.startsWith('api/files?') ? { status: 400, body: { error: { code: 'bad_request', message } } } : undefined));
    b.m.body.type('Here');
    await b.m.attach.add([file('a.txt', 'text/plain')]);
    expect([b.chips(), b.button.disabled, b.button.dataset.tip]).toEqual([['a.txt' + shown + 'Try again'], true, 'A file did not go up: try again or take it off']);
    fail = false;
    b.m.attach.node.querySelector('.text-btn')!.click();
    await settle();
    expect([b.chips(), b.button.disabled]).toEqual([['a.txt3 B'], false]);
  });

  it.each(['before it is read', 'while it goes up'])('one taken off %s is not sent', async (when) => {
    let free = (): void => {};
    const b = await box((path) => (path.startsWith('api/files?') ? new Promise<undefined>((done) => { free = () => done(undefined); }) : undefined));
    b.m.body.type('Without it');
    const going = b.m.attach.add([file('a.txt', 'text/plain')]);
    if (when === 'while it goes up') await vi.waitFor(() => expect(b.uploads()).toHaveLength(1), { interval: 1 });
    b.m.attach.node.querySelector('.icon-btn')!.click();
    free();
    await going;
    expect([b.chips(), b.button.disabled, b.uploads().length]).toEqual([[], false, when === 'while it goes up' ? 1 : 0]);
    await b.m.send();
    expect(b.sent.at(-1)!.body).not.toHaveProperty('files');
  });

  it('come from the file choice, a paste and a drop; copied text stays text', async () => {
    const b = await box();
    const { input, button } = b.m.attach;
    let opened = 0;
    Object.assign(input, { click: () => { opened++; } });
    button.click();
    input.files = [file('chosen.txt', 'text/plain')];
    input.dispatch('change');
    const paste = (files: File[], text: string): boolean => {
      let kept = false;
      b.m.body.dispatch('paste', { clipboardData: { files, getData: () => text }, preventDefault: () => { kept = true; } } as object);
      return kept;
    };
    expect(paste([file('pasted.txt', 'text/plain')], '')).toBe(true);
    expect(paste([file('named.txt', 'text/plain')], 'named.txt')).toBe(true);
    expect(paste([file('cells.png', 'image/png')], 'a\tb')).toBe(false);
    b.m.body.dispatch('paste', {});
    await settle();
    expect([opened, b.m.attach.count()]).toEqual([1, 3]);

    const zone = document.createElement('div') as unknown as Fake;
    zone.append(b.m.body);
    const drag = (type: string, target: object, types = ['Files']): { held: boolean; effect: string } => {
      const e = { held: false, target, dataTransfer: { types, files: [file(type + '.txt', 'text/plain')], dropEffect: '' }, preventDefault() { e.held = true; } };
      b.global[type]!(e);
      return { held: e.held, effect: e.dataTransfer.dropEffect };
    };
    const inside = { closest: () => zone };
    expect(drag('dragenter', inside)).toEqual({ held: true, effect: 'copy' });
    expect(zone.className).toBe('dropping');
    // A piece of text in the zone has no closest of its own.
    expect(drag('dragover', { parentElement: inside })).toEqual({ held: true, effect: 'copy' });
    // Anywhere else nothing happens, and the page is not left.
    expect(drag('dragover', { closest: () => null })).toEqual({ held: true, effect: 'none' });
    expect(zone.className).toBe('');
    expect(drag('dragover', inside, ['text/plain']).held).toBe(false);
    drag('dragover', inside);
    b.global.dragleave!({ relatedTarget: zone });
    expect(zone.className).toBe('dropping');
    b.global.dragleave!({ relatedTarget: null });
    drag('dragover', inside);
    b.global.dragend!({});
    expect(zone.className).toBe('');
    expect(drag('drop', inside, ['text/plain']).held).toBe(false);
    expect(drag('drop', { closest: () => null }).held).toBe(true);
    drag('drop', inside);
    await settle();
    expect(b.m.attach.count()).toBe(4);
    expect(b.m.attach.save().at(-1)!.name).toBe('drop.txt');
  });
});

describe('a draft with files', () => {
  it('keeps ids and names, comes back after a reload, and goes at sign-out', async () => {
    const b = await box();
    await b.m.attach.add([file('a.txt', 'text/plain')]);
    const d = b.m.save();
    expect(d.files).toEqual([{ key: expect.any(String), id: 1, name: 'a.txt', type: 'text/plain', size: 3, secret: false }]);
    expect(JSON.stringify(d)).not.toContain('abc');
    // The same document: the same item. A new one: what was up comes back, what was on its way is said.
    b.m.load(d);
    b.m.load({ files: [{ key: 'gone', id: 5, name: 'old.txt', type: 'text/plain', size: 1 }, { key: 'lost', name: 'half.txt' }] as Item[] });
    expect(b.chips()).toEqual(['old.txt1 B']);
    expect(b.m.attach.node.textContent).toContain('half.txt was still going up when the page was left: attach it again.');
    const { forgetDrafts, draftsBack } = await load<{ forgetDrafts: () => void; draftsBack: () => void }>('box.js');
    forgetDrafts();
    b.m.load(d);
    // Signed out, the page knows the file by the draft alone.
    expect(b.chips()).toEqual(['a.txt3 B']);
    sessionStorage.setItem('murmur-out', 'elsewhere');
    draftsBack();
  });

  it('of an upload that ends after the sign-out stays forgotten', async () => {
    let free = (): void => {};
    const b = await box((path) => (path.startsWith('api/files?') ? new Promise<undefined>((done) => { free = () => done(undefined); }) : undefined));
    const going = b.m.attach.add([file('a.txt', 'text/plain')]);
    await vi.waitFor(() => expect(b.uploads()).toHaveLength(1), { interval: 1 });
    const changed = vi.fn();
    const { forgetAttached } = await load<{ forgetAttached: () => void }>('attach.js');
    forgetAttached();
    b.m.body.addEventListener('input', changed);
    free();
    await going;
    expect(b.chips()).toEqual(['a.txtUploading']);
  });
});

interface Shown {
  fileRow: (files: object[]) => Fake; showPicture: (files: object[], i: number) => void; forgetFiles: () => void; address: (f: object) => Promise<string>;
  saveFile: (f: object) => Promise<void>; addressOfBytes: (type: string, b: ArrayBuffer) => string; SHOWN: Set<string>;
}
const picture = (id: number, name = 'p' + id + '.png', size = 3): Item => ({ id, name, type: 'image/png', size });
const DATA = 'data:image/png;base64,' + btoa('abc');

describe('the files of a message', () => {
  async function shown(answer?: Parameters<typeof browser>[0]) {
    const page = await browser(answer);
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
    const lib = await load<Shown>('attached.js');
    const gets = (): string[] => page.sent.map((s) => s.path);
    return { ...page, ...lib, gets };
  }

  it('are pictures in a row, decided by type and never by name, and chips', async () => {
    const s = await shown();
    const row = s.fileRow([picture(1), { id: 2, name: 'x.png', type: 'text/plain', size: 3 }, { id: 3, name: 'a.pdf', type: 'application/pdf', size: 3 }]);
    s.body.append(row);
    await settle();
    expect(row.querySelectorAll('img').map((i) => [(i as Fake & { src?: string }).src, i.attrs.alt])).toEqual([[DATA, 'p1.png']]);
    expect(row.querySelectorAll('.file-chip').map((c) => c.textContent)).toEqual(['x.png3 B', 'a.pdf3 B']);
    expect(s.gets()).toEqual(['api/files/1']);
    row.querySelectorAll('.file-chip')[0]!.click();
    await settle();
    expect(s.gets()).toEqual(['api/files/1', 'api/files/2']);
  });

  it('load when they come near the screen, each once, the least used dropped when there are too many', async () => {
    const watched: Array<{ node: Fake; seen: (hit: boolean) => void }> = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private fn: (e: object[]) => void) {}
      observe(node: Fake): void { watched.push({ node, seen: (hit) => this.fn([{ target: node, isIntersecting: hit }]) }); }
      unobserve(): void {}
    });
    const s = await shown();
    s.fileRow([picture(1), picture(2)]);
    watched[0]!.seen(false);
    expect(s.gets()).toEqual([]);
    watched[0]!.seen(true);
    watched[1]!.seen(true);
    await s.address(picture(1));
    expect(s.gets()).toEqual(['api/files/1', 'api/files/2']);
    // 30 MB and 30 MB are more than the cache holds: the older one goes.
    await s.address(picture(3, 'c.png', 30 * MB));
    await s.address(picture(4, 'd.png', 30 * MB));
    await s.address(picture(3, 'c.png', 30 * MB));
    expect(s.gets().slice(2)).toEqual(['api/files/3', 'api/files/4', 'api/files/3']);
    s.forgetFiles();
    await s.address(picture(1));
    expect(s.gets().at(-1)).toBe('api/files/1');
  });

  it('that fail become a chip to press again, and saving says why', async () => {
    let fail = true;
    const s = await shown(() => (fail ? { status: 404, body: { error: { code: 'unknown_file', message: 'unknown file' } } } : undefined));
    const row = s.fileRow([picture(1)]);
    s.body.append(row);
    await settle();
    const chip = row.querySelector('.file-chip')!;
    expect(chip.dataset.tip).toBe('p1.png did not load. Press to try again');
    fail = false;
    chip.listeners.click![0]!({ currentTarget: chip } as object);
    await settle();
    expect((row.querySelector('img') as Fake & { src?: string }).src).toBe(DATA);
    row.querySelector('img')!.dispatch('error');
    expect(row.querySelectorAll('.file-chip')).toHaveLength(1);
    fail = true;
    await s.saveFile(picture(2));
    expect(s.said.toasts).toEqual(['unknown file']);
  });

  it('show a picture whole: stepped with the arrows, saved, closed', async () => {
    const s = await shown((path) => (path === 'api/files/3' ? { status: 404, body: { error: { code: 'unknown_file', message: 'unknown file' } } } : undefined));
    const row = s.fileRow([picture(1), picture(2), picture(3)]);
    s.body.append(row);
    row.querySelectorAll('.pic')[0]!.click();
    const layer = s.said.layers[0]!.node;
    const at = (): string[] => [layer.querySelector('h2')!.textContent, layer.querySelector('.whole-s')!.textContent];
    await settle();
    expect(at()).toEqual(['p1.png', '3 B, 1 of 3']);
    layer.dispatch('keydown', { key: 'ArrowRight' });
    layer.dispatch('keydown', { key: 'a' });
    expect(at()).toEqual(['p2.png', '3 B, 2 of 3']);
    layer.dispatch('keydown', { key: 'ArrowLeft' });
    layer.querySelectorAll('.icon-btn').find((b) => b.attrs['aria-label'] === 'Previous picture')!.click();
    await settle();
    expect(at()).toEqual(['p3.png', 'unknown file']);
    layer.querySelectorAll('.icon-btn').find((b) => b.attrs['aria-label'] === 'Next picture')!.click();
    // Stepped on before a picture could fail: the reason is not put under another one.
    layer.dispatch('keydown', { key: 'ArrowLeft' });
    layer.dispatch('keydown', { key: 'ArrowRight' });
    layer.querySelector('.btn')!.click();
    await settle();
    expect(s.gets().at(-1)).toBe('api/files/1');
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    layer.querySelectorAll('.icon-btn').find((b) => b.attrs['aria-label'] === 'Close')!.click();
    await vi.advanceTimersByTimeAsync(260);
    vi.useRealTimers();
    expect([s.said.layers.length, layer.parent]).toEqual([0, null]);
  });

  it('stay an icon in the box, or out of the cache, when their content cannot be read', async () => {
    const s = await shown(() => ({ status: 404, body: { error: { code: 'unknown_file', message: 'unknown file' } } }));
    const { makeTray } = await load<{ makeTray: (changed: () => void) => Tray }>('attach.js');
    const tray = makeTray(() => {});
    s.body.append(tray.node);
    tray.load([{ key: 'k', ...picture(8) }]);
    tray.remove(99);
    s.global.dragover!({});
    await settle();
    expect([tray.count(), tray.node.querySelectorAll('img')]).toEqual([1, []]);
    const { keepPicture } = await load<{ keepPicture: (f: object, b: object) => void }>('attached.js');
    keepPicture(picture(9), { arrayBuffer: () => Promise.reject(new Error('gone')) });
    await settle();
    await expect(s.address(picture(9))).rejects.toThrow('unknown file');
    const rows = (files: object[]): number => s.fileRow(files).querySelectorAll('.files-row').length;
    expect([rows([picture(1)]), rows([{ id: 2, name: 'a.txt', type: 'text/plain', size: 3 }])]).toEqual([1, 1]);
    tray.remove(8);
    expect(tray.count()).toBe(0);
  });

  it('show one alone without arrows, and close it at sign-out', async () => {
    const s = await shown();
    s.showPicture([picture(1)], 0);
    const layer = s.said.layers[0]!.node;
    layer.dispatch('keydown', { key: 'ArrowRight' });
    expect(layer.querySelectorAll('.icon-btn')).toHaveLength(1);
    layer.querySelector('.layer-scrim')!.click();
    expect(s.said.layers).toHaveLength(0);
    s.showPicture([picture(1)], 0);
    s.forgetFiles();
    expect(s.said.layers).toHaveLength(0);
  });
});
