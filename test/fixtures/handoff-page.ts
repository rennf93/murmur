import type { HandoffLine, HandoffList, HandoffLocal, HandoffResult, HandoffWait } from '../../src/protocol.js';

export const AT = Date.parse('2026-12-26T10:00:00Z');

export const list = <T>(items: T[], total = items.length): HandoffList<T> => ({ total, items });

export const message = (id: number, over: Partial<HandoffWait> = {}): HandoffLine & HandoffWait => ({
  id, threadId: 7, from: 'ben', kind: 'decision', at: AT - id * 60_000, text: 'text ' + String(id), on: ['ada'], ...over,
});

export const messages = (count: number, over: Partial<HandoffWait> = {}, from = 1): Array<HandoffLine & HandoffWait> =>
  Array.from({ length: count }, (_, i) => message(from + i, over));

export const session = (over: Partial<NonNullable<HandoffResult['session']>> = {}): NonNullable<HandoffResult['session']> => ({
  role: null, groups: [], client: 'claude', cwd: null, machine: 'studio', here: true, presence: 'offline', transcripts: [], ...over,
});

export const result = (over: Partial<HandoffResult> = {}): HandoffResult => ({
  what: 'session', name: 'ada', madeAt: AT, since: AT - 2 * 86_400_000, until: AT, session: session(),
  owner: list([]), decisions: list([]), waits: list([]), waitsFor: list([]), people: list([]), threads: list([]), files: [], ...over,
});

export const local = (over: Partial<HandoffLocal> = {}): HandoffLocal => ({ trees: [], quiet: 0, unread: [], files: list([]), pages: list([]), said: list([]), ...over });
