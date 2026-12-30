// As much of a DOM as the dashboard's own element builder needs, for tests that press a page's buttons. Not a browser:
// no layout, and a selector is one tag or class.
import { vi } from 'vitest';

export interface FakeEvent { type?: string; key?: string; repeat?: boolean; currentTarget?: Fake; metaKey?: boolean; relatedTarget?: Fake | null; button?: number; clientX?: number; detail?: number; pointerId?: number; shiftKey?: boolean; preventDefault?: () => void; stopPropagation?: () => void }
type Listener = (e: FakeEvent) => unknown;

export class Fake {
  childNodes: Fake[] = [];
  parent: Fake | null = null;
  attrs: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  dataset: Record<string, string> = {};
  style: Record<string, unknown> = { removeProperty() {}, setProperty() {} };
  className = '';
  value = '';
  hidden = false;
  disabled = false;
  inert = false;
  offsetHeight = 0;
  /** How wide a test says it is drawn, in px. */
  width = 0;
  scrollHeight = 0;
  private own = '';

  constructor(readonly tag: string) {}

  classList = {
    add: (c: string): void => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), c])].join(' '); },
    remove: (c: string): void => { this.className = this.className.split(' ').filter((x) => x && x !== c).join(' '); },
    toggle: (c: string, on: boolean): void => { this.classList[on ? 'add' : 'remove'](c); },
    contains: (c: string): boolean => this.className.split(' ').includes(c),
  };

  get textContent(): string { return this.own + this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(text: string) { this.replaceChildren(); this.own = text; }
  get children(): Fake[] { return this.childNodes.filter((c) => c.tag !== '#text'); }
  get firstElementChild(): Fake | null { return this.children[0] ?? null; }
  get firstChild(): Fake | null { return this.childNodes[0] ?? null; }
  get lastChild(): Fake | null { return this.childNodes.at(-1) ?? null; }
  get lastElementChild(): Fake | null { return this.children.at(-1) ?? null; }
  get childElementCount(): number { return this.children.length; }
  get parentNode(): Fake | null { return this.parent; }
  private sibling(by: number): Fake | null { return this.parent?.children[this.parent.children.indexOf(this) + by] ?? null; }
  get nextElementSibling(): Fake | null { return this.sibling(1); }
  get previousElementSibling(): Fake | null { return this.sibling(-1); }
  get isConnected(): boolean { return this.tag === 'body' || (this.parent?.isConnected ?? false); }

  setAttribute(name: string, v: string): void {
    this.attrs[name] = v;
    if (name === 'disabled') this.disabled = true;
    if (name === 'hidden') this.hidden = true;
    if (name === 'class') this.className = v;
    if (name.startsWith('data-')) this.dataset[name.slice(5)] = v;
  }
  getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
  removeAttribute(name: string): void { delete this.attrs[name]; }
  append(...kids: Array<Fake | string>): void { for (const k of kids) this.insertBefore(k, null); }
  appendChild(kid: Fake): void { this.append(kid); }
  insertBefore(kid: Fake | string, at: Fake | null): void {
    const node = typeof kid === 'string' ? text(kid) : kid;
    node.remove();
    node.parent = this;
    this.childNodes.splice(at === null ? this.childNodes.length : this.childNodes.indexOf(at), 0, node);
  }
  replaceChildren(...kids: Array<Fake | string>): void {
    this.own = '';
    for (const c of [...this.childNodes]) c.remove();
    this.append(...kids);
  }
  replaceWith(kid: Fake): void {
    this.parent?.insertBefore(kid, this);
    this.remove();
  }
  remove(): void {
    if (!this.parent) return;
    const had = this.contains(page.activeElement) ? page.activeElement : null;
    // A browser says so, all the way up, when what had the focus is taken out.
    for (let n = had; n; n = n.parent) n.dispatch('focusout', { relatedTarget: null });
    if (had && this.parent?.isConnected) page.activeElement = page.body;
    if (!this.parent) return;
    this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1);
    this.parent = null;
  }
  contains(other: Fake | null): boolean { return other !== null && (other === this || this.contains(other.parent)); }
  private matches(selector: string): boolean {
    if (selector === '[inert]') return this.inert || 'inert' in this.attrs;
    const found = /^(?::scope > )?(\w*)(?:#([\w-]+))?((?:\.[\w-]+)*)(?:\[data-k="(.*)"\])?$/.exec(selector);
    if (!found) return false;
    const [, tag, id, classes, key] = found as unknown as [string, string, string | undefined, string, string | undefined];
    return (!id || this.attrs.id === id) && (!tag || this.tag === tag) && (key === undefined || this.dataset.k === key) && classes.split('.').filter(Boolean).every((c) => this.classList.contains(c));
  }
  querySelectorAll(selector: string): Fake[] {
    return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  querySelector(selector: string): Fake | null { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector: string): Fake | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  addEventListener(type: string, fn: Listener): void { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(): void {}
  dispatch(type: string, e: FakeEvent = {}): void { for (const fn of this.listeners[type] ?? []) fn({ preventDefault() {}, stopPropagation() {}, ...e }); }
  dispatchEvent(e: Event): void { this.dispatch(e.type); }
  click(): void { if (!this.disabled) this.dispatch('click'); }
  type(value: string): void { this.value = value; this.dispatch('input'); }
  focus(): void {
    if (page.activeElement === this) return;
    page.activeElement = this;
    this.dispatch('focus');
  }
  scrollIntoView(): void {}
  setSelectionRange(): void {}
  getBoundingClientRect(): { width: number } { return { width: this.width }; }
  setPointerCapture(): void {}
  getClientRects(): number[] { return this.isConnected ? [1] : []; }
}

/** No layout here, so nothing ever changes size. */
export class FakeResizeObserver { observe(): void {} disconnect(): void {} }

function text(value: string): Fake {
  const node = new Fake('#text');
  node.textContent = value;
  return node;
}

export const page = { body: new Fake('body'), activeElement: null as Fake | null };

/** Puts a fresh page where the dashboard's modules look for a browser. */
export function fakeBrowser(): Fake {
  page.body = new Fake('body');
  page.activeElement = page.body;
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); }, removeItem: (k: string) => { kept.delete(k); } };
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('document', {
    createElement: (tag: string) => new Fake(tag),
    createElementNS: (_: string, tag: string) => new Fake(tag),
    createTextNode: text,
    documentElement: { dataset: {} },
    querySelector: () => null,
    querySelectorAll: (selector: string) => page.body.querySelectorAll(selector),
    addEventListener: () => {},
    contains: (n: Fake) => n.isConnected,
    get activeElement() { return page.activeElement; },
    get body() { return page.body; },
    hidden: true,
  });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal('location', { pathname: '/', href: 'http://x/' });
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { fn(); });
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('getComputedStyle', () => ({ fontSize: '16px' }));
  return page.body;
}
