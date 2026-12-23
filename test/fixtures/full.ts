import { THREAD_CAP, UNREAD_CAP } from '../../src/protocol.js';
import type { Store } from '../../src/store.js';

// Rows written straight through the store: that many real sends would be rate limited.
export function fillThread(store: Store, threadId: number, upTo = THREAD_CAP): void {
  for (let i = store.messageCount(threadId); i < upTo; i++) {
    const body = 'filler ' + String(i);
    store.appendMessage({ threadId, sender: 'builder', body, deliveredBody: body, truncated: false, refs: [], mode: 'push', isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: 1 });
  }
}

// UNREAD_CAP unread delivery rows for one handle, in a thread of their own.
export function fillInbox(store: Store, handle: string): void {
  const threadId = store.createThread('builder', 1);
  fillThread(store, threadId, UNREAD_CAP);
  for (const row of store.threadMessages(threadId, null)) {
    store.addDeliveries(row.id, [handle], 1);
  }
}
