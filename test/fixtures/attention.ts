// "Needs attention" of Overview with real modules over a fake DOM: the broker is `fetch`.
import { vi } from 'vitest';
import { Fake, fakeBrowser, page } from './dom.js';

interface Message { id: number; threadId: number; sender: string; kind: string; firstLine: string; createdAt: number }
export interface Attention {
  paint: () => number;
  host: Fake;
  rows: () => Fake[];
  button: (name: string, within?: Fake) => Fake;
  box: () => Fake;
  asked: string[];
  /** The bodies of the replies, in the order they went out. */
  sent: unknown[];
  inbox: (ids: number[]) => void;
  reply: { answer: () => Promise<Response> };
  /** What the broker holds: the text of every message (null: it cannot be read) and the first line its inbox lists. */
  broker: { says: string | null | undefined; line: string | undefined };
  drafts: () => Record<string, { body: string }>;
  toasts: () => string;
  /** What a screen reader was told. */
  said: () => string[];
  focused: () => string | undefined;
  leave: () => void;
  signOut: () => void;
}
const load = async <T>(name: string): Promise<T> => await import(new URL('../../dashboard/' + name, import.meta.url).href) as T;
export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const question = (id: number, threadId = 1): Message => ({ id, threadId, sender: 'alpha', kind: 'question', firstLine: 'Question ' + String(id), createdAt: id });

/** says: the text of every message, null where the broker does not give it. line: the first line, where it is not the usual one.
    joins: what the question took in, which carries `files` files, or cannot be read (-1). */
export async function attention(ids: number[], { drafts = {}, says, line, joins, files = 0 }: { drafts?: Record<string, unknown>; says?: string | null; line?: string; joins?: number; files?: number } = {}): Promise<Attention> {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.resetModules();
  const body = fakeBrowser();
  const heard: Record<string, Array<() => void>> = {};
  Object.assign(window, { addEventListener: (type: string, fn: () => void) => { (heard[type] ??= []).push(fn); } });
  sessionStorage.setItem('murmur-drafts', JSON.stringify(drafts));
  const listed = new Set(ids);
  const asked: string[] = [];
  const sent: unknown[] = [];
  const reply = { answer: async (): Promise<Response> => { listed.delete(ids[0]!); return json({ messageId: 99, deliveries: [] }); } };
  const broker = { says, line };
  const threads = (): unknown[] => [...listed].map((id) => ({ threadId: 1, messages: [{ ...question(id), ...(broker.line === undefined ? {} : { firstLine: broker.line }) }] }));
  vi.stubGlobal('fetch', async (url: string, o: { method: string; body?: string }) => {
    const path = url.replace(/^.*?api\//, '').replace(/\?.*$/, '');
    asked.push(o.method + ' ' + path);
    if (path === 'reply') { sent.push(JSON.parse(o.body!)); return reply.answer(); }
    if (path === 'inbox') return json({ threads: threads(), unreadTotal: listed.size });
    if (path === 'thread' && broker.says !== null) {
      if (files < 0 && url.includes('messageId=' + String(joins))) return json({}, 500);
      const held = files > 0 ? [{ id: joins, body: 'Done.', files: Array.from({ length: files }, (_, i) => ({ id: i })) }] : [];
      return json({ messages: [...ids.map((id) => ({ id, body: broker.says ?? 'Question ' + String(id), joins })), ...held], replyTo: ['alpha'] });
    }
    if (path === 'ack') return json({ acknowledged: [] });
    return json({}, 500);
  });
  const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
  const panel = document.createElement('section') as unknown as Fake;
  panel.className = 'panel';
  const host = document.createElement('div') as unknown as Fake;
  panel.append(document.createElement('h2') as unknown as Fake, host);
  const told: string[] = [];
  const live = Object.defineProperty(new Fake('div'), 'textContent', { set: (text: string) => { if (text) told.push(text); } });
  Object.assign(el, { signin: Object.assign(document.createElement('div'), { hidden: true }), toasts: document.createElement('div'), live, view: document.createElement('div') });
  body.append(panel, el.toasts!);
  const { state, onRedraw } = await load<{ state: Record<string, unknown>; onRedraw: (part: string, fn: () => void) => void }>('state.js');
  const inbox = (now: number[]): void => {
    listed.clear();
    now.forEach((id) => listed.add(id));
    Object.assign(state, { inbox: { threads: threads(), unreadTotal: now.length } });
  };
  // The frame hands these in: the connection pill and the sign-in screen.
  (await load<{ onTrouble: (conn: () => void, lost: () => void) => void }>('api.js')).onTrouble(() => {}, () => {});
  Object.assign(state, { owner: 'you', skew: 0 });
  inbox(ids);
  const { paintAttention } = await load<{ paintAttention: (h: Fake) => number }>('overview-attention.js');
  const paint = (): number => paintAttention(host);
  onRedraw('list', paint);
  paint();
  return {
    paint, host, asked, sent, inbox, reply, broker,
    rows: () => host.querySelectorAll('.ask'),
    button: (name, within = host) => within.querySelectorAll('button').find((b) => b.textContent === name)!,
    box: () => host.querySelector('textarea.dock-ta')!,
    drafts: () => JSON.parse(sessionStorage.getItem('murmur-drafts') ?? '{}') as Record<string, { body: string }>,
    toasts: () => el.toasts!.textContent,
    said: () => told,
    focused: () => page.activeElement?.dataset.k,
    leave: () => { for (const fn of heard.pagehide ?? []) fn(); },
    signOut: () => { el.signin!.hidden = false; },
  };
}
export const settle = async (ms = 0): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); };
