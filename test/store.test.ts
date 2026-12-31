import Database from 'better-sqlite3';
import { copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store, groupForStarter } from '../src/store.js';
import { MurmurCore } from '../src/core.js';
import type { MapResult } from '../src/protocol.js';
import { usageRows } from './fixtures/usage.js';

let dir: string;
let dbPath: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-store-'));
  dbPath = join(dir, 'murmur.db');
  store = Store.open(dbPath);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

interface AppendOpts {
  sender?: string;
  body?: string;
  refs?: string[];
  mode?: string;
  isReply?: boolean;
  inReplyTo?: number | null;
  verdict?: string | null;
  via?: string | null;
  kind?: string | null;
  supersedes?: number | null;
  truncated?: boolean;
  groups?: string[];
  createdAt?: number;
}

function appendMessage(threadId: number, opts: AppendOpts = {}): { id: number; seq: number } {
  return store.appendMessage({
    threadId,
    sender: opts.sender ?? 's',
    body: opts.body ?? 'body',
    deliveredBody: opts.body ?? 'body',
    truncated: opts.truncated ?? false,
    refs: opts.refs ?? [],
    mode: opts.mode ?? 'push',
    isReply: opts.isReply ?? false,
    inReplyTo: opts.inReplyTo ?? null,
    verdict: opts.verdict ?? null,
    via: opts.via ?? null,
    kind: opts.kind ?? null,
    supersedes: opts.supersedes ?? null,
    ...(opts.groups === undefined ? {} : { groups: opts.groups }),
    createdAt: opts.createdAt ?? 1,
  });
}

// Intercepts db.prepare so the matching aggregate query returns no row from
// get(), exercising the defensive fallbacks against an impossible-by-SQLite
// state. The real statement handles everything else.
function withMissingGetRow(matches: (sql: string) => boolean, run: () => void): void {
  const anyStore = store as unknown as { db: Database.Database; statements: Map<string, unknown> };
  // Statements are cached per SQL text: start from an empty cache so the
  // patched prepare is reached, and drop what it produced afterwards.
  anyStore.statements.clear();
  const realPrepare = anyStore.db.prepare.bind(anyStore.db);
  const patched = ((sql: string) => {
    const stmt = realPrepare(sql);
    if (matches(sql)) {
      const wrapped = Object.create(stmt) as typeof stmt;
      wrapped.get = () => undefined;
      return wrapped;
    }
    return stmt;
  }) as unknown as typeof anyStore.db.prepare;
  anyStore.db.prepare = patched;
  try {
    run();
  } finally {
    anyStore.db.prepare = realPrepare;
    anyStore.statements.clear();
  }
}

describe('Store', () => {
  it('creates the full schema and turns on WAL and foreign keys', () => {
    const raw = new Database(dbPath);
    try {
      const tables = (
        raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name);
      for (const table of ['deliveries', 'group_members', 'groups', 'messages', 'native_transports', 'peers', 'sessions', 'threads']) {
        expect(tables).toContain(table);
      }
      expect(raw.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(raw.pragma('foreign_keys', { simple: true })).toBe(1);
    } finally {
      raw.close();
    }
  });

  it('upserts peers, refreshing profile fields and never dropping the owner flag', () => {
    store.upsertPeer('alpha', 'Alpha', 'dev', false, 10);
    expect(store.getPeer('alpha')).toEqual({
      handle: 'alpha',
      display: 'Alpha',
      role: 'dev',
      isOwner: false,
      createdAt: 10,
      lastSeenAt: 10,
      lastHookActivityAt: null,
      hookState: null,
      archivedAt: null,
    });
    store.upsertPeer('alpha', null, null, true, 20);
    expect(store.getPeer('alpha')).toMatchObject({ display: 'Alpha', role: 'dev', isOwner: true, lastSeenAt: 20 });
    store.upsertPeer('alpha', 'Again', 'boss', false, 30);
    expect(store.getPeer('alpha')).toMatchObject({ display: 'Again', role: 'boss', isOwner: true, lastSeenAt: 30 });
    store.upsertPeer('beta', null, null, false, 40);
    expect(store.listPeers().map((p) => p.handle)).toEqual(['alpha', 'beta']);
    expect(store.getPeer('missing')).toBeNull();
  });

  it('renames a peer and repoints the native transport atomically', () => {
    store.upsertPeer('old', 'Display', null, false, 5);
    store.upsertNativeTransport('old', '/tmp/native.sock', 'tok', 6);
    const resolved = store.createThread('old', 6);
    store.updateThread(resolved, { state: 'resolved', stateAt: 6, stateBy: 'old' });
    store.renamePeer('old', 'new');
    expect(store.threadMeta(resolved)?.stateBy).toBe('new');
    expect(store.getPeer('old')).toBeNull();
    expect(store.getPeer('new')).toMatchObject({ display: 'Display' });
    expect(store.getNativeTransport('old')).toBeNull();
    expect(store.getNativeTransport('new')).toEqual({ owner: 'new', socketPath: '/tmp/native.sock', token: 'tok' });
  });

  it('merges one peer into another, keeping the target row where both hold the same thing', () => {
    store.upsertPeer('home', null, null, false, 1);
    store.upsertPeer('standin', null, null, false, 2);
    store.upsertNativeTransport('home', '/home.sock', 'th', 3);
    store.upsertNativeTransport('standin', '/standin.sock', 'ts', 4);
    store.createGroup('both', 5);
    store.addMember('both', 'home', 5);
    store.addMember('both', 'standin', 5);
    const thread = store.createThread('standin', 6);
    const sent = appendMessage(thread, { sender: 'standin', via: 'standin' });
    store.addDeliveries(sent.id, ['home', 'standin'], 7);
    store.updateThread(thread, { state: 'resolved', stateAt: 7, stateBy: 'standin' });
    store.mergePeer('standin', 'home');
    expect(store.threadMeta(thread)?.stateBy).toBe('home');
    expect(store.getPeer('standin')).toBeNull();
    expect(store.getNativeTransport('home')?.socketPath).toBe('/standin.sock');
    expect(store.listGroups().find((g) => g.name === 'both')?.members).toEqual(['home']);
    expect(store.messageById(sent.id)).toMatchObject({ sender: 'home', via: 'home' });
    expect(store.getDeliveries(sent.id).map((d) => d.recipient)).toEqual(['home']);
    // A stand-in without a transport leaves the target's in place.
    store.upsertPeer('bare', null, null, false, 8);
    store.mergePeer('bare', 'home');
    expect(store.getNativeTransport('home')?.socketPath).toBe('/standin.sock');
  });

  it.each([['the merged one', 5, 9], ['the kept one', 9, 5]])('a merged membership began when the earlier of the two did: %s', (_name, standin, home) => {
    store.upsertPeer('home', null, null, false, 1);
    store.upsertPeer('standin', null, null, false, 2);
    store.upsertPeer('third', null, null, false, 3);
    store.createGroup('both', 1);
    store.addMember('both', 'third', 7);
    store.addMember('both', 'home', home);
    store.addMember('both', 'standin', standin);
    store.mergePeer('standin', 'home');
    expect(store.listGroups()[0]?.members).toEqual(['home', 'third']);
  });

  it('refuses to rename onto an occupied handle and allows a same-handle rename', () => {
    store.upsertPeer('a', null, null, false, 1);
    store.upsertPeer('b', null, null, false, 2);
    expect(() => store.renamePeer('a', 'b')).toThrowError('peer handle already exists: b');
    expect(() => store.renamePeer('a', 'a')).not.toThrowError();
    expect(store.getPeer('a')).not.toBeNull();
    expect(store.getPeer('b')).not.toBeNull();
  });

  it('runs the group lifecycle without stale members after recreate', () => {
    store.createGroup('dev', 1);
    store.createGroup('ops', 2);
    store.addMember('dev', 'zeta', 3);
    store.addMember('dev', 'alpha', 3);
    store.addMember('ops', 'beta', 4);
    expect(store.listGroups()).toEqual([
      { name: 'dev', createdAt: 1, threadId: null, members: ['alpha', 'zeta'] },
      { name: 'ops', createdAt: 2, threadId: null, members: ['beta'] },
    ]);
    store.removeMember('dev', 'zeta');
    expect(store.listGroups()[0]?.members).toEqual(['alpha']);
    store.deleteGroup('dev');
    expect(store.listGroups().map((g) => g.name)).toEqual(['ops']);
    store.createGroup('dev', 9);
    expect(store.listGroups().find((g) => g.name === 'dev')?.members).toEqual([]);
  });

  it('assigns per-thread seq values monotonically across interleaved appends', () => {
    const threadA = store.createThread('s', 1);
    const threadB = store.createThread('s', 1);
    const ids: number[] = [];
    ids.push(appendMessage(threadA, { createdAt: 2 }).id);
    ids.push(appendMessage(threadB, { createdAt: 3 }).id);
    expect(store.threadMessages(threadA, null).map((m) => m.seq)).toEqual([0]);
    expect(store.threadMessages(threadB, null).map((m) => m.seq)).toEqual([0]);
    ids.push(appendMessage(threadA, { createdAt: 4 }).id);
    ids.push(appendMessage(threadA, { createdAt: 5 }).id);
    ids.push(appendMessage(threadB, { createdAt: 6 }).id);
    expect(store.threadMessages(threadA, null).map((m) => m.seq)).toEqual([0, 1, 2]);
    expect(store.threadMessages(threadB, null).map((m) => m.seq)).toEqual([0, 1]);
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i]).toBeGreaterThan(ids[i - 1] as number);
    }
  });

  it('stores and maps message fields round trip', () => {
    const tid = store.createThread('s', 1);
    const { id, seq } = appendMessage(tid, {
      sender: 'alice',
      body: 'full body',
      refs: ['r1', 'r2'],
      mode: 'notify',
      isReply: true,
      inReplyTo: 42,
      verdict: 'agree',
      truncated: true,
      createdAt: 7,
    });
    expect(seq).toBe(0);
    const row = store.messageById(id);
    expect(row).toEqual({
      id,
      threadId: tid,
      seq: 0,
      sender: 'alice',
      body: 'full body',
      deliveredBody: 'full body',
      truncated: true,
      refsJson: '["r1","r2"]',
      mode: 'notify',
      isReply: true,
      inReplyTo: 42,
      verdict: 'agree',
      via: null,
      kind: null,
      supersedes: null,
      groupsJson: null,
      toAll: false,
      ownerBy: null,
      createdAt: 7,
      root: id,
    });
    expect(store.messageById(99999)).toBeNull();
    expect(store.messageCount(tid)).toBe(1);
    expect(store.messageCount(99999)).toBe(0);
  });

  it('adds queued delivery rows and applies partial patches', () => {
    const tid = store.createThread('s', 1);
    const { id } = appendMessage(tid, {});
    store.addDeliveries(id, ['b', 'a'], 99);
    const rows = store.getDeliveries(id);
    expect(rows.map((r) => r.recipient)).toEqual(['a', 'b']);
    expect(rows[0]).toEqual({
      messageId: id,
      recipient: 'a',
      state: 'queued',
      sentAt: null,
      deliveredAt: null,
      ackedAt: null,
      repliedAt: null,
      latencyMs: null,
    });
    store.updateDelivery(id, 'a', {});
    expect(store.getDeliveries(id)[0]?.state).toBe('queued');
    store.updateDelivery(id, 'a', { state: 'sent', sentAt: 5 });
    store.updateDelivery(id, 'a', { state: 'delivered', deliveredAt: 6 });
    store.updateDelivery(id, 'a', { ackedAt: 7 });
    store.updateDelivery(id, 'a', { state: 'replied', repliedAt: 8, latencyMs: 9 });
    expect(store.getDeliveries(id)[0]).toEqual({
      messageId: id,
      recipient: 'a',
      state: 'replied',
      sentAt: 5,
      deliveredAt: 6,
      ackedAt: 7,
      repliedAt: 8,
      latencyMs: 9,
    });
    expect(store.getDeliveries(424242)).toEqual([]);
  });

  it('ends a delivered reply acknowledged at the delivery time and lets it reach replied', () => {
    const tid = store.createThread('s', 1);
    const ask = appendMessage(tid, {});
    const reply = appendMessage(tid, { isReply: true, inReplyTo: ask.id });
    store.addDeliveries(ask.id, ['r'], 1);
    store.addDeliveries(reply.id, ['r'], 1);
    store.markDelivered(ask.id, 'r', 10);
    store.markDelivered(reply.id, 'r', 10);
    expect(store.getDeliveries(ask.id)[0]).toMatchObject({ state: 'delivered', deliveredAt: 10, ackedAt: null });
    expect(store.getDeliveries(reply.id)[0]).toMatchObject({ state: 'acknowledged', deliveredAt: 10, ackedAt: 10 });
    store.markReplied(reply.id, 'r', 12, 5);
    expect(store.getDeliveries(reply.id)[0]).toMatchObject({ state: 'replied', repliedAt: 12 });
  });

  it('turns reply rows left delivered by an older version into acknowledged once at open', () => {
    const tid = store.createThread('s', 1);
    const ask = appendMessage(tid, {});
    const reply = appendMessage(tid, { isReply: true, inReplyTo: ask.id });
    store.addDeliveries(ask.id, ['r'], 1);
    store.addDeliveries(reply.id, ['r'], 1);
    store.close();
    const raw = new Database(dbPath);
    raw.exec(
      "UPDATE deliveries SET state = 'delivered', delivered_at = 7 WHERE state = 'queued'; " +
      'UPDATE deliveries SET acked_at = 3 WHERE message_id = ' + String(reply.id) + ';',
    );
    raw.close();
    store = Store.open(dbPath);
    expect(store.getDeliveries(ask.id)[0]).toMatchObject({ state: 'delivered', ackedAt: null });
    // acked_at keeps an existing value, and the row stays acknowledged.
    expect(store.getDeliveries(reply.id)[0]).toMatchObject({ state: 'acknowledged', ackedAt: 3 });
    const raw2 = new Database(dbPath);
    raw2.exec("UPDATE deliveries SET state = 'delivered', acked_at = NULL WHERE message_id = " + String(reply.id));
    raw2.close();
    store.close();
    store = Store.open(dbPath);
    expect(store.getDeliveries(reply.id)[0]).toMatchObject({ state: 'acknowledged', ackedAt: 7 });
  });

  it('marks delivered, acked and replied with timestamps', () => {
    const tid = store.createThread('s', 1);
    const { id } = appendMessage(tid, {});
    store.addDeliveries(id, ['r'], 1);
    store.markDelivered(id, 'r', 10);
    expect(store.getDeliveries(id)[0]).toMatchObject({ state: 'delivered', deliveredAt: 10 });
    store.markAcked(id, 'r', 11);
    expect(store.getDeliveries(id)[0]).toMatchObject({ state: 'acknowledged', ackedAt: 11 });
    store.markReplied(id, 'r', 12, 250);
    expect(store.getDeliveries(id)[0]).toMatchObject({ state: 'replied', repliedAt: 12, latencyMs: 250 });
  });

  it('filters thread messages by sinceSeq', () => {
    const tid = store.createThread('s', 1);
    appendMessage(tid, { createdAt: 1 });
    appendMessage(tid, { createdAt: 2 });
    appendMessage(tid, { createdAt: 3 });
    expect(store.threadMessages(tid, null)).toHaveLength(3);
    expect(store.threadMessages(tid, 1).map((m) => m.seq)).toEqual([2]);
    expect(store.threadMessages(tid, 999)).toEqual([]);
    expect(store.threadMessages(424242, null)).toEqual([]);
  });

  it.each<[MessageKind | null, boolean]>([
    ['question', true], ['action', true], ['blocker', true], ['answer', false], ['fyi', false], ['status', false], [null, false],
  ])('counts a reply of kind %s as an ask of its sender only: %s', (kind, counts) => {
    const tid = store.createThread('s', 1);
    const own = appendMessage(tid, { sender: 'alpha' });
    const other = appendMessage(tid, { sender: 'beta' });
    const reply = appendMessage(tid, { sender: 'boss', via: 'alpha', isReply: true, inReplyTo: other.id, kind });
    expect(store.latestAsk(tid, 'alpha')?.id).toBe(counts ? reply.id : own.id);
    expect(store.latestAsk(tid, 'gamma')?.id).toBe(other.id);
    expect(store.latestAsk(tid)?.id).toBe(other.id);
  });

  it('finds the latest ask and the thread recipient handles', () => {
    const tid = store.createThread('s', 1);
    const ask1 = appendMessage(tid, {});
    const reply = appendMessage(tid, { isReply: true, inReplyTo: ask1.id });
    const ask2 = appendMessage(tid, {});
    expect(store.latestAsk(tid)?.id).toBe(ask2.id);
    expect(store.latestAsk(424242)).toBeNull();
    store.addDeliveries(ask2.id, ['beta', 'alpha'], 1);
    store.addDeliveries(reply.id, ['gamma'], 1);
    expect(store.threadRecipientHandles(tid)).toEqual(['alpha', 'beta', 'gamma']);
    expect(store.threadRecipientHandles(424242)).toEqual([]);
  });

  it('scopes readMessages to the recipient and skips empty id lists', () => {
    const tid = store.createThread('s', 1);
    const m1 = appendMessage(tid, { createdAt: 1 });
    const m2 = appendMessage(tid, { createdAt: 2 });
    store.addDeliveries(m1.id, ['a'], 1);
    store.addDeliveries(m2.id, ['b'], 1);
    expect(store.readMessages('a', [])).toEqual([]);
    expect(store.readMessages('a', [m1.id, m2.id]).map((m) => m.id)).toEqual([m1.id]);
    expect(store.readMessages('b', [m1.id, m2.id]).map((m) => m.id)).toEqual([m2.id]);
    expect(store.readMessages('nobody', [m1.id])).toEqual([]);
  });

  it('computes reply latencies per recipient and skips null rows', () => {
    const tid = store.createThread('s', 1);
    const m1 = appendMessage(tid, {});
    const m2 = appendMessage(tid, {});
    const m3 = appendMessage(tid, {});
    store.addDeliveries(m1.id, ['r'], 1);
    store.addDeliveries(m2.id, ['r'], 1);
    store.addDeliveries(m3.id, ['q'], 1);
    store.markReplied(m1.id, 'r', 10, 100);
    store.markReplied(m2.id, 'r', 11, 300);
    store.markReplied(m3.id, 'q', 12, 999);
    expect(store.replyLatencies('r')).toEqual([100, 300]);
    expect(store.replyLatencies('q')).toEqual([999]);
    expect(store.replyLatencies('nobody')).toEqual([]);
  });

  it('lists pending push messages filtered, ordered and capped', () => {
    const tid = store.createThread('s', 1);
    const m1 = appendMessage(tid, { createdAt: 1 });
    const m2 = appendMessage(tid, { createdAt: 2 });
    const m3 = appendMessage(tid, { createdAt: 3, mode: 'notify' });
    const m4 = appendMessage(tid, { createdAt: 4 });
    const m5 = appendMessage(tid, { createdAt: 5 });
    for (const message of [m1, m2, m3, m4, m5]) {
      store.addDeliveries(message.id, ['r'], 1);
    }
    store.markDelivered(m5.id, 'r', 6);
    expect(store.pendingPushFor('r', 10).map((e) => e.message.id)).toEqual([m4.id, m2.id, m1.id]);
    expect(store.pendingPushFor('r', 2).map((e) => e.message.id)).toEqual([m4.id, m2.id]);
    store.markReplied(m4.id, 'r', 9, 5);
    expect(store.pendingPushFor('r', 10).map((e) => e.message.id)).toEqual([m2.id, m1.id]);
    store.updateDelivery(m1.id, 'r', { state: 'sent' });
    expect(store.pendingPushFor('r', 10).map((e) => e.message.id)).toEqual([m2.id]);
    expect(store.pendingPushFor('nobody', 10)).toEqual([]);
  });

  it('computes inbox rows and unread totals regardless of the filter flag', () => {
    const tid = store.createThread('s', 1);
    const m1 = appendMessage(tid, { createdAt: 1 });
    const m2 = appendMessage(tid, { createdAt: 2 });
    const m3 = appendMessage(tid, { createdAt: 3 });
    const m4 = appendMessage(tid, { createdAt: 4 });
    for (const message of [m1, m2, m3, m4]) {
      store.addDeliveries(message.id, ['r'], 1);
    }
    store.markDelivered(m2.id, 'r', 5);
    store.markAcked(m3.id, 'r', 6);
    store.markReplied(m4.id, 'r', 7, 10);
    expect(store.inboxFor('r', true).messages.map((m) => m.id)).toEqual([m1.id, m2.id]);
    expect(store.inboxFor('r', false).messages).toHaveLength(4);
    expect(store.inboxFor('r', true).unreadTotal).toBe(2);
    expect(store.inboxFor('r', false).unreadTotal).toBe(2);
    expect(store.inboxFor('nobody', false)).toEqual({ messages: [], unreadTotal: 0 });
  });

  it('counts delivery states per recipient for explicit state lists', () => {
    const tid = store.createThread('s', 1);
    const m1 = appendMessage(tid, {});
    const m2 = appendMessage(tid, {});
    store.addDeliveries(m1.id, ['r'], 1);
    store.addDeliveries(m2.id, ['r'], 1);
    store.markDelivered(m1.id, 'r', 2);
    expect(store.deliveryStatesForRecipient('r', ['queued'])).toBe(1);
    expect(store.deliveryStatesForRecipient('r', ['queued', 'delivered'])).toBe(2);
    expect(store.deliveryStatesForRecipient('r', [])).toBe(0);
    expect(store.deliveryStatesForRecipient('nobody', ['queued'])).toBe(0);
  });

  it('keeps message history and deliveries when a group is deleted', () => {
    store.upsertPeer('alpha', null, null, false, 1);
    store.upsertPeer('beta', null, null, false, 2);
    store.createGroup('dev', 3);
    store.addMember('dev', 'beta', 4);
    const tid = store.createThread('alpha', 5);
    const { id } = appendMessage(tid, { sender: 'alpha' });
    store.addDeliveries(id, ['beta'], 6);
    store.deleteGroup('dev');
    expect(store.listGroups()).toEqual([]);
    expect(store.messageCount(tid)).toBe(1);
    expect(store.getDeliveries(id)).toHaveLength(1);
    expect(store.threadRecipientHandles(tid)).toEqual(['beta']);
  });

  it('upserts, reads and deletes native transports', () => {
    store.upsertNativeTransport('a', '/first.sock', 't1', 1);
    store.upsertNativeTransport('a', '/second.sock', 't2', 2);
    expect(store.getNativeTransport('a')).toEqual({ owner: 'a', socketPath: '/second.sock', token: 't2' });
    expect(store.getNativeTransport('b')).toBeNull();
    store.deleteNativeTransport('a');
    expect(store.getNativeTransport('a')).toBeNull();
  });

  it('falls back to zero counts when an aggregate row is missing', () => {
    const tid = store.createThread('s', 1);
    appendMessage(tid, {});
    store.addDeliveries(1, ['r'], 1);
    withMissingGetRow((sql) => sql.includes('COUNT(*)'), () => {
      expect(store.messageCount(tid)).toBe(0);
      expect(store.deliveryStatesForRecipient('r', ['queued'])).toBe(0);
    });
    expect(store.messageCount(tid)).toBe(1);
    expect(store.deliveryStatesForRecipient('r', ['queued'])).toBe(1);
  });

  it('falls back to seq 0 when the seq row is missing', () => {
    const tid = store.createThread('s', 1);
    withMissingGetRow((sql) => sql.includes('next_seq'), () => {
      expect(appendMessage(tid, {}).seq).toBe(0);
    });
    expect(store.threadMessages(tid, null).map((m) => m.seq)).toEqual([0]);
  });

  it('restricts the database and its wal and shm files to the owner', () => {
    store.upsertPeer('a', null, null, false, 1);
    for (const file of [dbPath, dbPath + '-wal', dbPath + '-shm']) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('opens a database with no files on disk without chmodding anything', () => {
    const memory = Store.open(':memory:');
    memory.upsertPeer('a', null, null, false, 1);
    expect(memory.listPeers().map((p) => p.handle)).toContain('a');
    memory.close();
  });

  it('cascades a rename through every table that references the handle', () => {
    store.upsertPeer('old', null, null, false, 1);
    store.upsertPeer('other', null, null, false, 1);
    const sid = store.insertSession({
      client: 'claude', cliSessionId: 'c1', handle: 'old', hostPid: 5, hostStart: 'S', transcriptPath: null, cwd: null, now: 1,
    });
    store.createGroup('dev', 1);
    store.addMember('dev', 'old', 1);
    const tid = store.createThread('old', 1);
    const m = appendMessage(tid, { sender: 'old' });
    const m2 = appendMessage(tid, { sender: 'other' });
    store.addDeliveries(m2.id, ['old'], 1);
    store.upsertNativeTransport('old', '/n.sock', 't', 1);
    store.renamePeer('old', 'fresh');
    expect(store.sessionById(sid)?.handle).toBe('fresh');
    expect(store.listGroups()[0]?.members).toEqual(['fresh']);
    expect(store.messageById(m.id)?.sender).toBe('fresh');
    expect(store.getDeliveries(m2.id)[0]?.recipient).toBe('fresh');
    expect(store.getNativeTransport('fresh')?.token).toBe('t');
    const raw = new Database(dbPath, { readonly: true });
    try {
      expect(raw.prepare('SELECT created_by FROM threads WHERE id = ?').get(tid)).toEqual({ created_by: 'fresh' });
    } finally {
      raw.close();
    }
  });

  it('inserts, finds, lists and patches sessions', () => {
    const a = store.insertSession({
      client: 'claude', cliSessionId: 'c1', handle: 'h', hostPid: 10, hostStart: 'T', hostMachine: null, hostLabel: null, hostFingerprint: null, transcriptPath: '/t', cwd: '/w', now: 5,
    });
    const b = store.insertSession({
      client: 'codex', cliSessionId: null, handle: 'h', hostPid: 10, hostStart: 'T', hostMachine: null, hostLabel: null, hostFingerprint: null, transcriptPath: null, cwd: null, now: 9,
    });
    expect(store.sessionById(a)).toEqual({
      id: a, client: 'claude', cliSessionId: 'c1', handle: 'h', hostPid: 10, hostStart: 'T', hostMachine: null, hostLabel: null, hostFingerprint: null,
      transcriptPath: '/t', cwd: '/w', state: null, stateAt: null, pinned: false, displacedFrom: null, renamedFrom: null, start: null, turnFrom: null, stopped: null, startedAt: 5, updatedAt: 5,
    });
    expect(store.sessionById(999)).toBeNull();
    expect(store.sessionByCliId('claude', 'c1')?.id).toBe(a);
    expect(store.sessionByCliId('codex', 'c1')).toBeNull();
    expect(store.sessionByHost(10, 'T', null)?.id).toBe(b);
    expect(store.sessionByHost(10, 'other', null)).toBeNull();
    expect(store.sessionByHost(10, 'T', 'mac#1')).toBeNull();
    // Any machine: the newest row of that pid and start, or all of them newest first.
    expect(store.sessionOfHost(10, 'T')?.id).toBe(b);
    expect(store.sessionOfHost(10, 'other')).toBeNull();
    expect(store.sessionsOfHost(10, 'T').map((r) => r.id)).toEqual([b, a]);
    expect(store.sessionsOfHost(10, 'other')).toEqual([]);
    expect(store.sessionsForHandle('h').map((r) => r.id)).toEqual([b, a]);
    expect(store.sessionsForHandle('nobody')).toEqual([]);
    expect(store.listSessions().map((r) => r.id)).toEqual([b, a]);
    store.updateSession(a, {});
    expect(store.sessionById(a)?.client).toBe('claude');
    store.updateSession(a, {
      client: 'gemini', cliSessionId: 'c2', hostPid: 11, hostStart: 'U', hostMachine: 'mac#1', hostLabel: 'mac', hostFingerprint: 'f'.repeat(32), transcriptPath: null, cwd: null,
      state: 'busy', stateAt: 20, pinned: 1, displacedFrom: 'old', updatedAt: 30,
    });
    expect(store.sessionById(a)).toEqual({
      id: a, client: 'gemini', cliSessionId: 'c2', handle: 'h', hostPid: 11, hostStart: 'U', hostMachine: 'mac#1', hostLabel: 'mac', hostFingerprint: 'f'.repeat(32),
      transcriptPath: null, cwd: null, state: 'busy', stateAt: 20, pinned: true, displacedFrom: 'old', renamedFrom: null, start: null, turnFrom: null, stopped: null, startedAt: 5, updatedAt: 30,
    });
  });

  it('reassigns a session, moving the native transport to the target handle', () => {
    const id = store.insertSession({
      client: 'claude', cliSessionId: null, handle: 'from', hostPid: 1, hostStart: 'T', transcriptPath: null, cwd: null, now: 1,
    });
    store.upsertNativeTransport('from', '/f.sock', 'tf', 1);
    store.upsertNativeTransport('to', '/t.sock', 'tt', 1);
    store.reassignSession(id, 'from', 'to');
    expect(store.sessionById(id)?.handle).toBe('to');
    expect(store.getNativeTransport('from')).toBeNull();
    expect(store.getNativeTransport('to')).toEqual({ owner: 'to', socketPath: '/f.sock', token: 'tf' });
  });

  it('reports history and deletes a peer with its native transport', () => {
    store.upsertPeer('p', null, null, false, 1);
    expect(store.peerHasHistory('p')).toBe(false);
    store.createGroup('g', 1);
    store.addMember('g', 'p', 1);
    expect(store.peerHasHistory('p')).toBe(true);
    store.removeMember('g', 'p');
    const tid = store.createThread('x', 1);
    appendMessage(tid, { sender: 'p' });
    expect(store.peerHasHistory('p')).toBe(true);
    const other = appendMessage(tid, { sender: 'x' });
    store.addDeliveries(other.id, ['q'], 1);
    expect(store.peerHasHistory('q')).toBe(true);
    // A session a message was typed in, and a thread's opener, are history too.
    appendMessage(tid, { sender: 'x', via: 'v' });
    expect(store.peerHasHistory('v')).toBe(true);
    expect(store.peerHasHistory('x')).toBe(true);
    store.createThread('opener', 2);
    expect(store.peerHasHistory('opener')).toBe(true);
    store.upsertNativeTransport('p', '/s', 't', 1);
    store.deletePeer('p');
    expect(store.getPeer('p')).toBeNull();
    expect(store.getNativeTransport('p')).toBeNull();
  });
  it('gives per conversation the newest thing that waits for the owner', () => {
    store.upsertPeer('boss', null, null, true, 1);
    store.upsertPeer('a', null, null, false, 1);
    store.createGroup('squad', 1);
    const thread = (group: string | null): number => store.createThread('a', 1, undefined, group);
    const say = (threadId: number, kind: string | null, state = 'queued', body = 'first\nsecond'): number => {
      const { id } = appendMessage(threadId, { sender: 'a', kind, body, createdAt: 5 });
      store.addDeliveries(id, ['boss'], 5);
      if (state === 'acknowledged') {
        store.markAcked(id, 'boss', 6);
      } else if (state === 'delivered') {
        store.markDelivered(id, 'boss', 6);
      }
      return id;
    };
    const first = thread('squad');
    say(first, 'question');
    const next = store.createThread('a', 2, { threadId: first, name: '' });
    const newest = say(next, 'blocker');
    say(next, 'fyi');
    const done = thread(null);
    say(done, 'action', 'acknowledged');
    say(done, null);
    const loose = thread(null);
    const read = say(loose, 'action', 'delivered');
    const found = store.waitingOwner('boss');
    expect(found).toEqual([
      { conversation: first, threadId: next, id: newest, sender: 'a', group: 'squad', body: 'first\nsecond', createdAt: 5 },
      { conversation: loose, threadId: loose, id: read, sender: 'a', group: null, body: 'first\nsecond', createdAt: 5 },
    ]);
    // Still unread, but nothing to answer: the asker resolved it, the owner archived it or wrote in it since.
    const resolved = thread(null);
    say(resolved, 'question');
    store.updateThread(resolved, { state: 'resolved', stateAt: 6, stateBy: 'a' });
    const archived = thread(null);
    say(archived, 'question');
    store.updateThread(archived, { archivedAt: 6 });
    const written = thread(null);
    say(written, 'question');
    appendMessage(written, { sender: 'boss', createdAt: 6 });
    expect(store.waitingOwner('boss')).toEqual(found);
    // The threads the dashboard lists as waiting, the parts of one put together.
    const listed = (JSON.parse(store.waitingThreads()) as number[]).map((t) => (t === next ? first : t));
    expect(new Set(found.map((w) => w.conversation))).toEqual(new Set(listed));
  });

  it('keeps what was sent to the phone, and which of it still stands', () => {
    expect(store.ntfySent(1)).toBeNull();
    store.ntfyNote(1, 4, 'topic-a', 10);
    store.ntfyNote(2, 5, 'topic-b', 11);
    store.ntfyNote(1, 7, 'topic-c', 12);
    store.ntfyCleared(2);
    expect(store.ntfySent(1)).toEqual({ conversation: 1, messageId: 7, topic: 'topic-c', at: 12 });
    expect(store.ntfySent(2)).toEqual({ conversation: 2, messageId: 0, topic: '', at: 11 });
    expect(store.ntfyStanding()).toEqual([store.ntfySent(1)]);
  });

  // Each hot read or write must reach its rows through an index. The SQL is
  // taken from the statement cache after one call, so the plan checked is the
  // plan that runs.
  it('plans every hot statement without a full table scan', () => {
    const anyStore = store as unknown as { statements: Map<string, unknown> };
    const plansOf = (call: () => void): string[] => {
      anyStore.statements.clear();
      call();
      const raw = new Database(dbPath);
      try {
        return [...anyStore.statements.keys()].flatMap((sql) => {
          const marks = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => 1);
          const rows = raw.prepare('EXPLAIN QUERY PLAN ' + sql).all(...marks) as Array<{ detail: string }>;
          return rows.map((r) => r.detail);
        });
      } finally {
        raw.close();
      }
    };
    store.upsertPeer('a', null, null, false, 1);
    const tid = store.createThread('a', 1);
    const { id } = appendMessage(tid, { sender: 'a' });
    store.addDeliveries(id, ['b'], 1);
    store.insertSession({ client: 'claude', cliSessionId: 'x', handle: 'b', hostPid: 1, hostStart: 'S', transcriptPath: null, cwd: null, now: 1 });
    const calls: Array<[string, () => void]> = [
      ['pendingPushFor', () => store.pendingPushFor('b', 10)],
      ['deliveryStatesForRecipient', () => store.deliveryStatesForRecipient('b', ['queued', 'sent'])],
      ['getDeliveries', () => store.getDeliveries(id)],
      ['inboxFor', () => store.inboxFor('b', true)],
      ['replyLatencies', () => store.replyLatencies('b')],
      ['threadRecipientHandles', () => store.threadRecipientHandles(tid)],
      ['threadMessages', () => store.threadMessages(tid, 0)],
      ['latestAsk', () => store.latestAsk(tid)],
      ['messageCount', () => store.messageCount(tid)],
      ['messageById', () => store.messageById(id)],
      ['appendMessage', () => appendMessage(tid)],
      ['sessionByHost', () => store.sessionByHost(1, 'S')],
      ['sessionByCliId', () => store.sessionByCliId('claude', 'x')],
      ['sessionsForHandle', () => store.sessionsForHandle('b')],
      ['markDelivered', () => store.markDelivered(id, 'b', 2)],
      ['addDeliveries', () => store.addDeliveries(id, ['c'], 2)],
      ['unheardReplies', () => store.unheardReplies('b', 1)],
      ['editMessage', () => store.editMessage(id, 'x', 'x', false)],
      ['lastChange', () => store.lastChange()],
      ['changedAfter', () => store.changedAfter(0, 10)],
      ['waitingOwner', () => store.waitingOwner('b')],
      ['ntfySent', () => store.ntfySent(tid)],
      ['ntfyStanding', () => store.ntfyStanding()],
    ];
    for (const [name, call] of calls) {
      // A MAX() no index serves reads the whole table too, and its plan is SEARCH with no index named.
      // "up" is the chain of one thread, built in memory from a constant and searched by MIN().
      const scans = plansOf(call).filter((detail) => /^SCAN\b(?!.*USING (COVERING )?INDEX idx_ntfy_standing)(?! CONSTANT ROW$| up$)|^SEARCH (?!up$)\w+$/.test(detail));
      expect(scans, name).toEqual([]);
    }
  });
  it('marks older messages a group\'s members got as sent to that group, once, and points the group at the earliest', () => {
    store.createGroup('squad', 10);
    for (const h of ['a', 'b', 'c']) {
      store.addMember('squad', h, 10);
    }
    store.createGroup('pair', 10);
    store.addMember('pair', 'a', 10);
    store.addMember('pair', 'b', 10);
    const sent = (thread: number, sender: string, to: string[], createdAt: number, isReply = false): number => {
      const { id } = appendMessage(thread, { sender, createdAt, isReply });
      store.addDeliveries(id, to, createdAt);
      return id;
    };
    const before = sent(store.createThread('renn', 5), 'renn', ['a', 'b', 'c'], 5);
    const t1 = store.createThread('renn', 20);
    const owner = sent(t1, 'renn', ['a', 'b', 'c'], 20);
    const reply = sent(t1, 'a', ['renn'], 21, true);
    const member = sent(store.createThread('a', 30), 'a', ['b', 'c'], 30);
    const withSelf = sent(store.createThread('b', 31), 'b', ['a', 'b', 'c'], 31);
    const dm = sent(store.createThread('a', 40), 'a', ['b'], 40);
    const toPair = sent(store.createThread('renn', 41), 'renn', ['a', 'b'], 41);
    store.close();
    const reset = (): void => {
      const raw = new Database(dbPath);
      raw.exec('UPDATE messages SET groups_json = NULL; UPDATE groups SET thread_id = NULL; PRAGMA user_version = 0;');
      raw.close();
    };
    reset();
    store = Store.open(dbPath);
    const groupsOf = (id: number): string[] => JSON.parse(store.messageById(id)?.groupsJson ?? '[]') as string[];
    expect([before, owner, reply, member, withSelf, dm, toPair].map(groupsOf)).toEqual([[], ['squad'], [], ['squad'], ['squad'], [], ['pair']]);
    expect(store.listGroups().map((g) => [g.name, g.threadId])).toEqual([['pair', store.messageById(toPair)?.threadId], ['squad', t1]]);
    // It runs once: a database already at version 1 is left alone.
    store.close();
    const raw = new Database(dbPath);
    raw.exec('UPDATE messages SET groups_json = NULL');
    raw.close();
    store = Store.open(dbPath);
    expect(groupsOf(owner)).toEqual([]);
  });

  it('adds the kind, supersedes and full-text index to an old database and backfills its rows', () => {
    store.close();
    rmSync(dbPath);
    const old = new Database(dbPath);
    old.exec(`
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL,
        body TEXT NOT NULL, delivered_body TEXT NOT NULL, truncated INTEGER NOT NULL, refs_json TEXT NOT NULL,
        mode TEXT NOT NULL, is_reply INTEGER NOT NULL, in_reply_to INTEGER, verdict TEXT, via TEXT, created_at INTEGER NOT NULL,
        UNIQUE (thread_id, seq)
      );
      INSERT INTO messages VALUES (1, 1, 0, 'alice', 'port 9975 stopped', 'x', 0, '["fleet-stop.sh"]', 'push', 0, NULL, NULL, NULL, 5);
    `);
    old.close();
    // Opening twice proves the index is created once.
    Store.open(dbPath).close();
    store = Store.open(dbPath);
    expect(store.messageById(1)).toMatchObject({ kind: null, supersedes: null });
    expect(store.search({ match: '"9975"', current: false, limit: 5 }).map((h) => h.message.id)).toEqual([1]);
    expect(store.search({ match: '"fleet"', current: false, limit: 5 }).map((h) => h.message.id)).toEqual([1]);
    const { id } = appendMessage(1, { body: 'new 9975 note' });
    expect(store.search({ match: '"9975"', current: false, limit: 5 }).map((h) => h.message.id).sort()).toEqual([1, id]);
  });

  describe('search', () => {
    // m1 old decision, m2 pivot superseding it, m3 a status by another sender in thread 2.
    function seed(): { d1: number; d2: number; st: number } {
      const t1 = store.createThread('alice', 1);
      const t2 = store.createThread('bob', 1);
      const d1 = appendMessage(t1, { sender: 'alice', body: 'use port 9975 for the model server', kind: 'decision', createdAt: 10 }).id;
      const d2 = appendMessage(t1, { sender: 'alice', body: 'move the model server to port 9980', kind: 'pivot', supersedes: d1, createdAt: 20 }).id;
      const st = appendMessage(t2, { sender: 'bob', body: 'model server restarted, path /srv/model/run.sh', kind: 'status', createdAt: 30 }).id;
      return { d1, d2, st };
    }
    const ids = (match: string, extra: Partial<Parameters<Store['search']>[0]> = {}): number[] =>
      store.search({ match, current: false, limit: 10, ...extra }).map((h) => h.message.id);

    it('matches words, numbers, prefixes and refs, newest first on equal rank, with a bracketed snippet', () => {
      const { d1, d2, st } = seed();
      expect(ids('"model"')).toEqual([st, d2, d1]);
      expect(ids('"9975"')).toEqual([d1]);
      expect(ids('"restart"*')).toEqual([st]);
      expect(store.search({ match: '"9975"', current: false, limit: 1 })[0]?.snippet).toContain('[9975]');
    });

    it.each([
      ['kinds', { kinds: ['status'] }, 'st'],
      ['sender', { sender: 'alice' }, 'd2,d1'],
      ['threadId', { threadId: 2 }, 'st'],
      ['sinceMs', { sinceMs: 20 }, 'st,d2'],
      ['current', { current: true }, 'st,d2'],
      ['limit', { limit: 1 }, 'st'],
    ])('filters by %s', (_name, extra, expected) => {
      const found = seed();
      const want = expected.split(',').map((k) => found[k as keyof typeof found]);
      expect(ids('"model"', extra)).toEqual(want);
    });
  });

  // The page is chosen first and its snippets are made after: rows, order and snippets as one query gave them.
  describe('a page of search hits', () => {
    const long = 'port ' + 'filler '.repeat(40) + 'at the end of a long note';
    function seed(): void {
      const t1 = store.createThread('alice', 1, undefined, 'api');
      const t2 = store.createThread('bob', 1);
      const d1 = appendMessage(t1, { sender: 'alice', body: 'port port port, the decision', kind: 'decision', createdAt: 10 }).id;
      appendMessage(t2, { sender: 'bob', body: long, createdAt: 20 });
      appendMessage(t1, { sender: 'alice', body: 'the port moves', kind: 'pivot', supersedes: d1, createdAt: 30 });
      appendMessage(t2, { sender: 'bob', body: 'port and port again', kind: 'status', createdAt: 40 });
      appendMessage(t2, { sender: 'carol', body: 'nothing of it here', createdAt: 50 });
    }
    const page = (extra: Partial<Parameters<Store['search']>[0]>): Array<[number, string]> =>
      store.search({ match: '"port"', current: false, limit: 10, ...extra }).map((h) => [h.message.id, h.snippet]);
    const one: [number, string] = [1, '[port] [port] [port], the decision'];
    const two: [number, string] = [2, '[port] ' + 'filler '.repeat(15).trimEnd() + '...'];
    const three: [number, string] = [3, 'the [port] moves'];
    const four: [number, string] = [4, '[port] and [port] again'];

    it.each<[string, Partial<Parameters<Store['search']>[0]>, Array<[number, string]>]>([
      ['by relevance', {}, [one, four, three, two]],
      ['newest first', { sort: 'new' }, [four, three, two, one]],
      ['the second page by relevance', { limit: 2, offset: 2 }, [three, two]],
      ['the second page, newest first', { sort: 'new', limit: 2, offset: 2 }, [two, one]],
      ['past the end', { offset: 9 }, []],
      ['of one kind', { kinds: ['status'] }, [four]],
      ['of one sender', { sender: 'alice' }, [one, three]],
      ['of one thread', { threadId: 2 }, [four, two]],
      ['since a time', { sinceMs: 30, limit: 1 }, [four]],
      ['still current', { current: true }, [four, three, two]],
      ['of one group', { group: 'api' }, [one, three]],
    ])('%s', (_name, extra, want) => {
      seed();
      expect(page(extra)).toEqual(want);
    });

    it('marks the hits of a longer snippet where asked', () => {
      seed();
      expect(page({ marked: true, sort: 'new', limit: 2 })).toEqual([[4, '\u0002port\u0003 and \u0002port\u0003 again'], [3, 'the \u0002port\u0003 moves']]);
    });
  });

  it('threadTail, threadRange and threadLatestSeq read only the rows asked for', () => {
    const t = store.createThread('a', 1);
    const all = Array.from({ length: 8 }, () => appendMessage(t, {}).seq);
    expect(store.threadTail(t, 3).map((m) => m.seq)).toEqual([5, 6, 7]);
    expect(store.threadRange(t, 2, 4).map((m) => m.seq)).toEqual([2, 3, 4]);
    expect(store.threadRange(t, -5, 1).map((m) => m.seq)).toEqual([0, 1]);
    expect(store.threadLatestSeq(t)).toBe(all.length - 1);
    expect(store.threadLatestSeq(999)).toBeNull();
  });

  it('messagesAfter lists messages above an id, oldest first, with their recipients', () => {
    const t = store.createThread('a', 1);
    const m1 = appendMessage(t, {}).id;
    const m2 = appendMessage(t, {}).id;
    store.addDeliveries(m2, ['zed', 'bob'], 1);
    const rows = store.messagesAfter(m1, 10);
    expect(rows.map((r) => [r.message.id, r.recipients])).toEqual([[m2, ['bob', 'zed']]]);
    expect(store.messagesAfter(0, 1).map((r) => r.message.id)).toEqual([m1]);
  });

  it('pendingNotifyFor lists queued notify messages oldest first and skips pushes and delivered ones', () => {
    const t = store.createThread('a', 1);
    const n1 = appendMessage(t, { mode: 'notify', createdAt: 1 }).id;
    const n2 = appendMessage(t, { mode: 'notify', createdAt: 2 }).id;
    const p = appendMessage(t, { mode: 'push', createdAt: 3 }).id;
    for (const id of [n1, n2, p]) {
      store.addDeliveries(id, ['bob'], 1);
    }
    store.markDelivered(n1, 'bob', 5);
    expect(store.pendingNotifyFor('bob', 10, 0).map((m) => m.id)).toEqual([n2]);
    expect(store.pendingNotifyFor('bob', 10, 3)).toEqual([]);
  });

  it('migrates a 0.2.1 database by adding the via and pinned columns', () => {
    store.close();
    rmSync(dbPath);
    const old = new Database(dbPath);
    old.exec(`
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL,
        body TEXT NOT NULL, delivered_body TEXT NOT NULL, truncated INTEGER NOT NULL, refs_json TEXT NOT NULL,
        mode TEXT NOT NULL, is_reply INTEGER NOT NULL, in_reply_to INTEGER, verdict TEXT, created_at INTEGER NOT NULL,
        UNIQUE (thread_id, seq)
      );
      CREATE TABLE sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, client TEXT NOT NULL, cli_session_id TEXT, handle TEXT NOT NULL,
        host_pid INTEGER NOT NULL, host_start TEXT NOT NULL, transcript_path TEXT, cwd TEXT, state TEXT, state_at INTEGER,
        started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (client, cli_session_id)
      );
      INSERT INTO messages VALUES (1, 1, 0, 'alice', 'hi', 'hi', 0, '[]', 'push', 0, NULL, NULL, 5);
      INSERT INTO sessions VALUES (1, 'claude', 'c1', 'alice', 10, 'T', NULL, NULL, 'idle', 5, 5, 5);
    `);
    old.close();
    // Opening twice proves the guard: the second open finds the columns.
    Store.open(dbPath).close();
    store = Store.open(dbPath);
    expect(store.messageById(1)?.via).toBeNull();
    expect(store.sessionById(1)?.pinned).toBe(false);
    const { id } = appendMessage(1, { sender: 'alice', via: 'old-name' });
    expect(id).toBe(2);
    store.upsertPeer('old-name', null, null, false, 1);
    store.renamePeer('old-name', 'new-name');
    expect(store.messageById(id)?.via).toBe('new-name');
    store.updateSession(1, { pinned: 1 });
    expect(store.sessionById(1)?.pinned).toBe(true);
  });

  it('migrates a database without thread state, groups on messages or a group thread: old rows read open, unnamed, ungrouped', () => {
    store.close();
    rmSync(dbPath);
    const old = new Database(dbPath);
    old.exec(`
      CREATE TABLE threads (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, created_by TEXT NOT NULL);
      CREATE TABLE groups (name TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL,
        body TEXT NOT NULL, delivered_body TEXT NOT NULL, truncated INTEGER NOT NULL, refs_json TEXT NOT NULL,
        mode TEXT NOT NULL, is_reply INTEGER NOT NULL, in_reply_to INTEGER, verdict TEXT, via TEXT, kind TEXT, supersedes INTEGER,
        created_at INTEGER NOT NULL, UNIQUE (thread_id, seq)
      );
      INSERT INTO threads VALUES (1, 5, 'alice');
      INSERT INTO groups VALUES ('crew', 5);
      INSERT INTO messages VALUES (1, 1, 0, 'alice', 'hi', 'hi', 0, '[]', 'push', 0, NULL, NULL, NULL, NULL, NULL, 5);
    `);
    old.close();
    Store.open(dbPath).close();
    store = Store.open(dbPath);
    expect(store.threadMeta(1)).toEqual({ name: null, state: 'open', stateAt: null, stateBy: null, archived: false, group: null, parent: null });
    expect(store.messageById(1)?.groupsJson).toBeNull();
    expect(store.listGroups()).toEqual([{ name: 'crew', createdAt: 5, threadId: null, members: [] }]);
    expect(store.threadList(10)).toMatchObject([{ threadId: 1, name: null, state: 'open', archived: false }]);
    expect(store.threadMeta(99)).toBeNull();
  });

  it('stores groups on a message and applies a thread patch key by key', () => {
    store.createGroup('ops', 1);
    const tid = store.createThread('s', 1);
    const { id } = appendMessage(tid, { groups: ['crew', 'ops'] });
    expect(store.messageById(id)?.groupsJson).toBe('["crew","ops"]');
    expect(store.threadList(10, undefined, { group: 'ops' }).map((t) => t.threadId)).toEqual([tid]);
    expect(store.threadList(10, undefined, { group: 'nope' })).toEqual([]);
    store.updateThread(tid, { name: 'n', state: 'resolved', stateAt: 9, stateBy: 'bob', archivedAt: 10 });
    expect(store.threadMeta(tid)).toEqual({ name: 'n', state: 'resolved', stateAt: 9, stateBy: 'bob', archived: true, group: null, parent: null });
    store.updateThread(tid, { archivedAt: null });
    expect(store.threadMeta(tid)).toMatchObject({ name: 'n', archived: false });
    store.createGroup('crew', 1);
    store.setGroupThread('crew', tid);
    expect(store.listGroups()[0]?.threadId).toBe(tid);
  });
});

describe('thread filters', () => {
  // t1: alpha asks beta, second line hidden. t2: named Limits, gamma writes crewmate. t3: alpha decides.
  function three(): void {
    const t1 = store.createThread('alpha', 1);
    store.addDeliveries(appendMessage(t1, { sender: 'alpha', body: 'retry policy\nhidden detail', createdAt: 1 }).id, ['beta'], 1);
    const t2 = store.createThread('gamma', 2);
    store.addDeliveries(appendMessage(t2, { sender: 'gamma', body: 'numbers', createdAt: 2 }).id, ['crewmate'], 2);
    store.updateThread(t2, { name: 'Rate limits' });
    const t3 = store.createThread('alpha', 3);
    appendMessage(t3, { sender: 'alpha', body: 'go', kind: 'decision', createdAt: 3 });
  }

  it.each<[string, Parameters<Store['threadList']>[2], number[]]>([
    ['participant who wrote', { participant: 'alpha' }, [3, 1]],
    ['participant who only received', { participant: 'crewmate' }, [2]],
    ['kinds', { kinds: ['decision', 'pivot'] }, [3]],
    ['no kinds at all', { kinds: [] }, [3, 2, 1]],
    ['text in the name, any case', { text: 'LIMITS' }, [2]],
    ['text in the opening line', { text: 'retry' }, [1]],
    ['text only in its second line', { text: 'hidden' }, []],
    ['an id', { text: 't3' }, [3]],
    ['a bare id', { text: '3' }, [3]],
    ['a percent sign as text', { text: '%' }, []],
    ['a word of any message', { words: ['hidden'] }, [1]],
    ['half a word', { words: ['idde'] }, [1]],
    ['text, or a message that matches', { text: 'limits', words: ['hidden'] }, [2, 1]],
    ['a match under another filter', { words: ['hidden'], participant: 'crewmate' }, []],
    ['all together with a filter', { participant: 'alpha', kinds: ['decision'], filter: 'open' }, [3]],
  ])('lists threads by %s', (_name, opts, expected) => {
    three();
    expect(store.threadList(10, undefined, opts).map((t) => t.threadId)).toEqual(expected);
  });

  it('pages through filtered threads without losing or repeating one', () => {
    for (let i = 0; i < 8; i += 1) {
      const t = store.createThread('alpha', 1);
      appendMessage(t, { sender: i < 5 ? 'alpha' : 'gamma', createdAt: i < 3 ? 1 : 2 });
    }
    const seen: number[] = [];
    let before: { lastAt: number; threadId: number } | undefined;
    for (;;) {
      const page = store.threadList(2, before, { participant: 'alpha' });
      if (page.length === 0) {
        break;
      }
      seen.push(...page.map((t) => t.threadId));
      before = page[page.length - 1];
    }
    expect(seen).toEqual([5, 4, 3, 2, 1]);
  });

  it('finds every decision of a thread, newest first, without words to search for', () => {
    const t = store.createThread('alpha', 1);
    const first = appendMessage(t, { kind: 'decision', body: 'one', createdAt: 1 }).id;
    appendMessage(t, { kind: 'status', createdAt: 2 });
    const last = appendMessage(t, { kind: 'pivot', body: 'two', createdAt: 3 }).id;
    appendMessage(store.createThread('alpha', 1), { kind: 'decision', createdAt: 4 });
    const found = store.search({ kinds: ['decision', 'pivot'], threadId: t, current: true, limit: 10 });
    expect(found.map((h) => h.message.id)).toEqual([last, first]);
    expect(store.search({ current: false, limit: 1 }).map((h) => h.message.id)).toEqual([last + 1]);
  });

  it('lists the references of a thread once, newest first, up to the limit', () => {
    const t = store.createThread('alpha', 1);
    appendMessage(t, { refs: ['a.ts', 'b.ts'] });
    appendMessage(t, { refs: ['c.ts', 'm7', 'a.ts'] });
    appendMessage(store.createThread('alpha', 1), { refs: ['other'] });
    expect(store.threadReferences(t, 50)).toEqual(['c.ts', 'm7', 'a.ts', 'b.ts']);
    expect(store.threadReferences(t, 2)).toEqual(['c.ts', 'm7']);
  });
});

describe('usage counts', () => {
  const push = { day: '2026-12-22', handle: 'alpha', kind: 'push' as const, chars: 100, own: 40, plain: 90 };
  const report = (fresh: number, day = '2026-12-22') => ({ record: 'r1', model: 'opus', days: [{ day, fresh, cached: 7, intro: 5 }] });

  it('adds up what a session was served, one row per day and kind', () => {
    for (const row of [push, push, { ...push, kind: 'card' as const }, { ...push, day: '2026-12-23' }]) store.addServed(row);
    expect(usageRows(dbPath).served).toEqual([
      { ...push, kind: 'card', count: 1 },
      { ...push, count: 2, chars: 200, own: 80, plain: 180 },
      { ...push, day: '2026-12-23', count: 1 },
    ]);
  });

  it.each([['the same report twice', 50, 50], ['a higher total', 80, 80], ['a lower total', 10, 50]])('after %s keeps the highest total', (_n, second, kept) => {
    store.putSpent('alpha', report(50));
    store.putSpent('alpha', report(second));
    expect(usageRows(dbPath).spent).toEqual([{ record: 'r1', day: '2026-12-22', handle: 'alpha', model: 'opus', fresh: kept, cached: 7, intro: 5 }]);
  });

  it('files a record under the handle and model that reported it last', () => {
    store.putSpent('alpha', report(50));
    store.putSpent('bravo', { ...report(50), model: 'sonnet' });
    expect(usageRows(dbPath).spent).toEqual([expect.objectContaining({ handle: 'bravo', model: 'sonnet' })]);
  });

  it.each([
    ['a rename', 'renamePeer', 'old', 'new', false],
    ['a rename to a name a removed session left counts under', 'renamePeer', 'old', 'new', true],
    ['a rename to itself', 'renamePeer', 'new', 'new', false],
    ['a merge', 'mergePeer', 'old', 'new', true],
  ] as const)('%s keeps every count', (_n, method, from, into, leftover) => {
    store.upsertPeer(from, null, null, false, 1);
    if (method === 'mergePeer') store.upsertPeer(into, null, null, false, 1);
    if (leftover) store.addServed({ ...push, handle: into });
    store.addServed({ ...push, handle: from });
    store.putSpent(from, report(50));
    store[method](from, into);
    const { served, spent } = usageRows(dbPath);
    expect(served).toEqual([expect.objectContaining({ handle: into, count: leftover ? 2 : 1, chars: leftover ? 200 : 100 })]);
    expect(spent).toEqual([expect.objectContaining({ handle: into, fresh: 50 })]);
  });

  it('leaves the counts of a removed session in place', () => {
    store.upsertPeer('alpha', null, null, false, 1);
    store.addServed(push);
    store.putSpent('alpha', report(50));
    store.deletePeer('alpha');
    const { served, spent } = usageRows(dbPath);
    expect([served.length, spent.length]).toEqual([1, 1]);
  });
});

describe('the same conversations, other ways', () => {
  // 60 messages of 1 to 60 characters, each delivered to two readers and the owner.
  function talk(): void {
    store.upsertPeer('renn', null, null, true, 1);
    const thread = store.createThread('alpha', 1);
    for (let n = 1; n <= 60; n += 1) {
      const { id } = appendMessage(thread, { body: 'x'.repeat(n), createdAt: n });
      store.addDeliveries(id, ['beta', 'gamma', 'renn'], n);
      for (const reader of ['beta', 'gamma', 'renn']) store.markDelivered(id, reader, n);
    }
  }
  // The sum of 1 to n.
  const upTo = (n: number): number => (n * (n + 1)) / 2;
  let once = upTo(60);
  let last50 = 0;
  let whole = 0;
  for (let n = 1; n <= 60; n += 1) {
    last50 += upTo(n) - upTo(Math.max(0, n - 50));
    whole += upTo(n);
  }

  it.each<[string, string[] | null, number]>([
    ['every session', null, 2],
    ['one of them', ['beta'], 1],
    ['nobody', [], 0],
  ])('sums once, the last 50 and the whole conversation for %s', (_n, members, readers) => {
    talk();
    expect(store.otherWays(0, members)).toMatchObject({ once: once * readers, last50: last50 * readers, whole: whole * readers });
  });

  // alpha and beta each write one message to two readers and the owner; the owner writes one too.
  it.each<[string, string[] | null, number, number]>([
    ['every session', null, 7, 14],
    ['what one of them wrote', ['alpha'], 4, 8],
    ['nobody', [], 0, 0],
  ])('counts what was written once and copied per reader by sender: %s', (_n, members, written, copied) => {
    store.upsertPeer('renn', null, null, true, 1);
    for (const [sender, body] of [['alpha', 'four'], ['beta', 'six'], ['renn', 'ignored']] as const) {
      const { id } = appendMessage(store.createThread(sender, 1), { sender, body });
      for (const reader of ['gamma', 'delta', 'renn']) {
        store.addDeliveries(id, [reader], 1);
        store.markDelivered(id, reader, 2);
      }
    }
    expect(store.otherWays(0, members)).toMatchObject({ written, copied });
  });

  it.each([['queued', 0], ['sent', 0], ['delivered', 4], ['read', 4], ['acked', 4], ['replied', 4]])('counts a delivery in state %s as %i', (state, once) => {
    store.upsertPeer('alpha', null, null, false, 1);
    const { id } = appendMessage(store.createThread('alpha', 1), { body: 'four' });
    store.addDeliveries(id, ['beta'], 1);
    store.updateDelivery(id, 'beta', { state });
    expect(store.otherWays(0, null).once).toBe(once);
  });

  it('leaves out earlier messages but still reads them again', () => {
    talk();
    expect(store.otherWays(60, ['beta'])).toEqual({ once: 60, last50: upTo(60) - upTo(10), whole: upTo(60), written: 0, copied: 0 });
  });
});

describe('what SendMessage would do with the same messages', () => {
  const NONE = { messages: 0, copies: 0, tools: 0, quiet: 0, waited: 0, longestMs: 0, asked: 0, answered: 0 };
  function session(handle: string, client: string): void {
    store.insertSession({ client, cliSessionId: handle + client, handle, hostPid: 1, hostStart: 'T', hostMachine: null, hostLabel: null,
      hostFingerprint: null, transcriptPath: null, cwd: null, now: 1 });
  }
  function say(sender: string, to: string[], opts: AppendOpts = {}, sentAt = 1000): number {
    const { id } = appendMessage(store.createThread(sender, 1), { sender, createdAt: 1000, ...opts });
    store.addDeliveries(id, to, 1);
    for (const reader of to) store.updateDelivery(id, reader, { state: 'delivered', sentAt });
    return id;
  }
  beforeEach(() => {
    store.upsertPeer('renn', null, null, true, 1);
    // alpha was Codex once: the newest session says what it is.
    session('alpha', 'codex');
    session('alpha', 'claude');
    session('beta', 'claude');
    session('cody', 'codex');
    const asked = say('alpha', ['beta', 'cody'], { kind: 'question' }, 1000 + 90_000);
    say('beta', ['alpha'], { inReplyTo: asked, isReply: true });
    const open = say('beta', ['alpha'], { kind: 'question' });
    // What the asker adds is no answer, and a silent question is no news, nor is its answer.
    say('beta', ['alpha'], { inReplyTo: open, isReply: true });
    const silent = say('beta', ['alpha'], { kind: 'question', mode: 'notify' });
    say('alpha', ['beta'], { kind: 'answer', mode: 'notify', inReplyTo: silent, isReply: true });
    say('alpha', ['beta'], { kind: 'fyi', mode: 'notify', inReplyTo: silent, isReply: true });
    say('cody', ['beta'], { mode: 'notify' }, 1000 + 120_000);
    // Nothing is known of who ghost runs.
    say('ghost', ['beta'], {}, 1000 + 60_000);
    say('renn', ['beta'], { kind: 'question' });
    say('alpha', ['renn']);
    say('alpha', ['beta'], { createdAt: 10 });
    say('alpha', ['beta'], { createdAt: 5000 });
  });

  it.each<[string, string[] | null, object]>([
    ['every session', null, { messages: 9, copies: 10, tools: 2, quiet: 2, waited: 1, longestMs: 90_000, asked: 3, answered: 2 }],
    ['the messages one of them sent or got', ['cody'], { messages: 2, copies: 2, tools: 2, quiet: 1, waited: 1, longestMs: 90_000, asked: 1, answered: 1 }],
    ['nobody', [], NONE],
  ])('counts %s', (_n, members, expected) => {
    expect(store.versus(100, 5000, members)).toEqual(expected);
  });
});

describe('a database from 0.6.0', () => {
  it('gains the archived and renamed-from columns and keeps its rows', () => {
    store.upsertPeer('alpha', null, null, false, 1);
    store.close();
    const old = new Database(dbPath);
    old.exec('ALTER TABLE peers DROP COLUMN archived_at; ALTER TABLE sessions DROP COLUMN renamed_from');
    old.close();
    store = Store.open(dbPath);
    expect(store.getPeer('alpha')).toMatchObject({ handle: 'alpha', archivedAt: null });
    store.setArchived(['alpha'], 5);
    expect(store.getPeer('alpha')?.archivedAt).toBe(5);
  });
});

describe('a database from before threads went on', () => {
  it('opens and its threads continue nothing', () => {
    const id = store.createThread('alpha', 1);
    store.close();
    const old = new Database(dbPath);
    old.exec('DROP INDEX idx_threads_continues; ALTER TABLE threads DROP COLUMN continues');
    old.close();
    store = Store.open(dbPath);
    expect([store.continuesOf(id), store.continuationOf(id)]).toEqual([null, null]);
  });

  it('opens an older database that has no column for announcements', () => {
    store.close();
    const old = new Database(dbPath);
    old.exec('ALTER TABLE messages DROP COLUMN to_all');
    old.close();
    store = Store.open(dbPath);
    const tid = store.createThread('alpha', 1);
    expect(store.messageById(appendMessage(tid).id)?.toAll).toBe(false);
  });
});

describe('who is out of a thread', () => {
  // A full thread that goes on twice, so it has three parts.
  function chain(): [number, number, number] {
    const first = store.createThread('ann', 1);
    const second = store.createThread('ann', 2, { threadId: first, name: 'Part two' });
    return [first, second, store.createThread('ann', 3, { threadId: second, name: 'Part three' })];
  }

  it.each([['the first part', 0], ['a middle part', 1], ['the last part', 2]])('holds in every part of a thread, also in one that begins later, from %s', (_name, at) => {
    const parts = chain();
    const apart = store.createThread('ann', 4);
    store.setLeft(parts[at]!, 'bob', true);
    store.setLeft(parts[at]!, 'cy', false);
    for (const part of [...parts, store.createThread('ann', 5, { threadId: parts[2], name: 'Part four' })]) {
      expect([...store.leftThread(part)]).toEqual([['bob', true], ['cy', false]]);
    }
    expect(store.leftThread(apart).size).toBe(0);
    store.setLeft(parts[2 - at]!, 'bob', null);
    expect([...store.leftThread(parts[at]!).keys()]).toEqual(['cy']);
  });

  it('leaves them out of who is in the thread', () => {
    const thread = store.createThread('ann', 1);
    store.addDeliveries(appendMessage(thread, { sender: 'ann' }).id, ['bob', 'cy'], 1);
    store.setLeft(thread, 'bob', true);
    expect(store.threadAudience(thread)).toEqual(['ann', 'cy']);
    expect(store.threadParticipants(thread)).toEqual(['ann', 'cy']);
  });

  it.each([
    ['a rename', () => store.renamePeer('bob', 'rob'), 'rob'],
    ['a merge', () => { store.upsertPeer('kim', null, null, false, 1); store.mergePeer('bob', 'kim'); }, 'kim'],
    ['a merge of two that are both out', () => {
      store.upsertPeer('kim', null, null, false, 1);
      store.setLeft(1, 'kim', false);
      store.mergePeer('bob', 'kim');
    }, 'kim'],
  ])('follows %s', (_name, change, now) => {
    store.upsertPeer('bob', null, null, false, 1);
    const thread = store.createThread('ann', 1);
    store.setLeft(thread, 'bob', false);
    change();
    expect([...store.leftThread(thread)]).toEqual([[now, false]]);
  });
});

describe('the group of a new thread', () => {
  const groups = [{ name: 'news', members: ['ann', 'ben'], starters: 'owner' as const }, { name: 'crew', members: ['ann'] }];

  it.each<[string, string, string[], string | null]>([
    ['its one team, not the group where only the owner starts threads', 'ann', [], 'crew'],
    ['none where that group is its only one', 'ben', [], null],
    ['the group it sends to where it has no team of its own', 'ben', ['crew'], 'crew'],
  ])('is %s', (_, starter, sentTo, group) => {
    expect(groupForStarter(groups, false, starter, sentTo)).toBe(group);
  });
});

describe('what a group is for', () => {
  const seen = (): unknown[] => {
    const raw = new Database(dbPath);
    const rows = raw.prepare('SELECT group_name, handle, at FROM group_seen ORDER BY handle').all();
    raw.close();
    return rows;
  };
  const setUp = (): void => {
    store.createGroup('crew', 1);
    store.setGroupAbout('crew', { description: 'ship', note: 'soon' }, 5);
    store.upsertPeer('bob', null, null, false, 1);
    store.sawGroup('bob', 'crew', 5);
  };

  it('opens an older database without the columns and tables', () => {
    store.close();
    const old = new Database(dbPath);
    old.exec('DROP TABLE files; DROP TABLE message_files; DROP TABLE pins; DROP TABLE group_seen; ALTER TABLE groups DROP COLUMN description; ALTER TABLE groups DROP COLUMN note; ALTER TABLE groups DROP COLUMN about_at; PRAGMA user_version = 6');
    old.close();
    store = Store.open(dbPath);
    setUp();
    expect(store.listGroups()).toEqual([{ name: 'crew', createdAt: 1, threadId: null, description: 'ship', note: 'soon', aboutAt: 5, members: [] }]);
    const file = { sha: 'ab', name: 'a.txt', type: 'text/plain', size: 1, by: 'bob' };
    const id = store.addFile(file, 1);
    store.renamePeer('bob', 'boss');
    expect(store.fileById(id)).toEqual({ id, ...file, by: 'boss' });
    store.upsertPeer('alpha', null, null, false, 1);
    store.mergePeer('boss', 'alpha');
    expect(store.fileById(id)!.by).toBe('alpha');
  });

  it('upgrades who was told a thread\'s note from the deliveries, so nobody is told twice', () => {
    store.upsertPeer('ann', null, null, false, 1);
    const first = store.createThread('ann', 1);
    const next = store.createThread('ann', 2, { threadId: first, name: 'x' });
    store.setAbout(first, { note: 'n' }, 5);
    for (const [threadId, to, createdAt] of [[first, 'before', 4], [next, 'had', 6], [next, 'waits', 6]] as const) {
      store.addDeliveries(appendMessage(threadId, { sender: 'ann', createdAt }).id, [to], createdAt);
    }
    store.close();
    const old = new Database(dbPath);
    old.exec("UPDATE deliveries SET state = 'delivered' WHERE recipient <> 'waits'; ALTER TABLE about_seen DROP COLUMN message_id; ALTER TABLE about_seen DROP COLUMN note; " +
      "INSERT INTO about_seen (handle, thread_id, at) VALUES ('viewer', " + String(first) + ', 5); PRAGMA user_version = 6');
    old.close();
    store = Store.open(dbPath);
    expect(['before', 'had', 'waits', 'viewer'].map((h) => store.knowsAbout(h, next))).toEqual([
      undefined, { at: 5, message: null, note: 1 }, undefined, { at: 5, message: null, note: 1 },
    ]);
  });

  it('upgrades a session and an open question of an older one: no turn seen, and loose where it answers nothing', () => {
    store.upsertPeer('ann', null, null, false, 1);
    const threadId = store.createThread('ann', 1);
    const parent = appendMessage(threadId, { sender: 'ann' }).id;
    const bare = appendMessage(threadId, { sender: 'ann', kind: 'question' }).id;
    const under = appendMessage(store.createThread('ann', 2), { sender: 'ann', kind: 'question' }).id;
    store.close();
    const old = new Database(dbPath);
    old.exec('UPDATE messages SET in_reply_to = ' + String(parent) + ' WHERE id = ' + String(under) + '; ALTER TABLE sessions DROP COLUMN turn_from; ' +
      'ALTER TABLE messages DROP COLUMN joins; ALTER TABLE open_questions DROP COLUMN loose; ' +
      "INSERT INTO sessions (client, handle, host_pid, host_start, started_at, updated_at) VALUES ('claude', 'ann', 1, 'x', 1, 1); " +
      'INSERT INTO open_questions (session_id, thread_id, message_id, fresh, window) SELECT 1, thread_id, id, 0, 0 FROM messages WHERE id IN (' +
      String(bare) + ', ' + String(under) + '); PRAGMA user_version = 6');
    old.close();
    store = Store.open(dbPath);
    expect(store.sessionById(1)!.turnFrom).toBeNull();
    expect(store.openQuestions(1).map((q) => [q.messageId, q.loose])).toEqual([[bare, true], [under, false]]);
  });

  it('keeps all of it over a rename of the group and drops all of it with the group', () => {
    setUp();
    store.renameGroup('crew', 'team');
    expect(store.listGroups()[0]).toMatchObject({ name: 'team', description: 'ship', note: 'soon' });
    expect(seen()).toEqual([{ group_name: 'team', handle: 'bob', at: 5 }]);
    store.deleteGroup('team');
    expect(seen()).toEqual([]);
  });

  it.each(['renamePeer', 'mergePeer'] as const)('%s carries what a session was told', (method) => {
    setUp();
    if (method === 'mergePeer') {
      store.upsertPeer('kim', null, null, false, 1);
      store.sawGroup('kim', 'crew', 3);
    }
    store[method]('bob', 'kim');
    expect(seen()).toEqual([{ group_name: 'crew', handle: 'kim', at: 5 }]);
  });
});

describe('who starts threads in a group', () => {
  it('opens an older database without the column, keeps the setting over a rename, and lists the open threads newest first', () => {
    store.close();
    const old = new Database(dbPath);
    old.exec('ALTER TABLE groups DROP COLUMN starters');
    old.exec("INSERT INTO groups (name, created_at) VALUES ('news', 1)");
    old.close();
    store = Store.open(dbPath);
    expect(store.listGroups()[0]).not.toHaveProperty('starters');
    store.setStarters('news', 'owner');
    store.renameGroup('news', 'daily');
    expect(store.listGroups()).toMatchObject([{ name: 'daily', starters: 'owner' }]);
    const ids = [1, 2, 3, 4].map(() => store.createThread('alpha', 1, undefined, 'daily'));
    for (const id of [ids[1]!, ids[0]!, ids[2]!, ids[3]!]) appendMessage(id);
    store.updateThread(ids[2]!, { state: 'resolved' });
    store.updateThread(ids[3]!, { archivedAt: 1 });
    expect(store.openThreads('daily', 3)).toEqual([ids[0], ids[1]]);
    expect(store.openThreads('daily', 1)).toEqual([ids[0]]);
  });
});

describe('a merge of two names that share messages', () => {
  const ask = (sender: string, recipients: string[]): number => {
    const id = appendMessage(store.createThread(sender, 1), { sender }).id;
    store.addDeliveries(id, recipients, 1);
    return id;
  };
  const states = (id: number): Array<[string, string]> => store.getDeliveries(id).map((d) => [d.recipient, d.state]);
  beforeEach(() => {
    for (const handle of ['old', 'neu', 'other']) {
      store.upsertPeer(handle, null, null, false, 1);
    }
  });

  it.each([['old', 'neu'], ['neu', 'old']])('leaves no delivery of what %s sent to %s', (sender, recipient) => {
    const id = ask(sender, [recipient, 'other']);
    store.mergePeer('neu', 'old');
    expect(states(id)).toEqual([['other', 'queued']]);
  });

  it.each([
    ['the joining name', 'neu', 'replied', 'queued'],
    ['the name that stays', 'old', 'replied', 'delivered'],
    ['the joining name', 'neu', 'sent', 'queued'],
    ['the name that stays', 'old', 'acknowledged', 'sent'],
  ])('keeps the further state, with its columns, when it is %s that has it (%s %s over %s)', (_what, further, state, behind) => {
    const id = ask('other', ['old', 'neu']);
    store.updateDelivery(id, further, { state, repliedAt: 7, latencyMs: 6 });
    store.updateDelivery(id, further === 'old' ? 'neu' : 'old', { state: behind });
    store.mergePeer('neu', 'old');
    expect(store.getDeliveries(id)).toMatchObject([{ recipient: 'old', state, repliedAt: 7, latencyMs: 6 }]);
  });

  it.each([
    ['fills an empty role', null, 'reviewer'],
    ['fills a blank role', '', 'reviewer'],
    ['keeps a role it has', 'lead', 'lead'],
  ])('%s', (_what, held, after) => {
    store.setRole('old', held);
    store.setRole('neu', 'reviewer');
    store.mergePeer('neu', 'old');
    expect(store.getPeer('old')?.role).toBe(after);
  });
});

describe('a database from before threads had groups', () => {
  it('an older database gets its threads\' groups once', () => {
    store.upsertPeer('boss', null, null, true, 1);
    const thread = (by: string, at: number, groups?: string[], body = 'x'): { threadId: number; id: number } => {
      const threadId = store.createThread(by, at);
      return { threadId, id: appendMessage(threadId, { sender: by, createdAt: at, body, ...(groups === undefined ? {} : { groups }) }).id };
    };
    const older = thread('a', 5);
    store.createGroup('api', 10);
    store.createGroup('docs', 10);
    for (const [group, handle] of [['api', 'a'], ['api', 'two'], ['docs', 'd'], ['docs', 'two']] as const) {
      store.addMember(group, handle, 10);
    }
    const conversation = thread('d', 20, ['api']);
    store.setGroupThread('api', conversation.threadId);
    const own = thread('a', 21, ['docs']);
    const child = thread('a', 22, undefined, 'see m' + String(own.id));
    const both = thread('two', 23, ['docs']);
    const neither = thread('two', 24);
    const owner = thread('boss', 25, ['docs']);
    const loose = thread('z', 26);
    const onward = store.createThread('z', 27, { threadId: own.threadId, name: 'x' });
    appendMessage(onward, { sender: 'z', createdAt: 27 });
    store.close();
    const reopen = (sql: string): void => {
      const raw = new Database(dbPath);
      raw.exec(sql);
      raw.close();
      store = Store.open(dbPath);
    };
    reopen('UPDATE threads SET group_name = NULL, parent = NULL; PRAGMA user_version = 1;');
    const groups = () => [older.threadId, conversation.threadId, own.threadId, child.threadId, both.threadId, neither.threadId, owner.threadId, loose.threadId, onward]
      .map((t) => store.threadMeta(t)?.group);
    expect(groups()).toEqual([null, 'api', 'api', 'api', 'docs', null, 'docs', null, 'api']);
    expect(store.threadMeta(child.threadId)?.parent).toBe(own.threadId);
    store.setThreadGroup(own.threadId, 'docs');
    store.close();
    reopen('SELECT 1');
    expect(store.threadMeta(own.threadId)?.group).toBe('docs');
  });
});

describe('a database from before questions stayed in their thread', () => {
  it('moves the open question over once, whichever way it is opened again', () => {
    store.upsertPeer('boss', null, null, true, 1);
    const threadId = store.createThread('ann', 1);
    const { id } = appendMessage(threadId, { sender: 'ann', kind: 'question' });
    store.addDeliveries(id, ['boss'], 1);
    store.close();
    const raw = new Database(dbPath);
    raw.prepare("INSERT INTO sessions (client, cli_session_id, handle, host_pid, host_start, started_at, updated_at, ask_id) VALUES ('claude', 'c', 'ann', 1, 's', 1, 1, ?)").run(id);
    raw.exec('DELETE FROM open_questions; DELETE FROM told; PRAGMA user_version = 3;');
    raw.close();
    for (let opened = 0; opened < 2; opened += 1) {
      store = Store.open(dbPath);
      const [session] = store.sessionsForHandle('ann');
      expect(store.openQuestions(session!.id)).toEqual([{ threadId, root: 0, messageId: id, fresh: false, window: false, loose: true }]);
      // What was stored counts as seen; the owner has no marks.
      expect([store.toldSeq('ann', threadId), store.toldSeq('boss', threadId)]).toEqual([0, null]);
      store.close();
    }
    // An older version ran on this database for a while and asked once more.
    const older = new Database(dbPath);
    older.prepare('UPDATE sessions SET ask_id = ?').run(id);
    older.exec('DELETE FROM open_questions');
    older.close();
    for (const left of [1, 0]) {
      store = Store.open(dbPath);
      const [session] = store.sessionsForHandle('ann');
      expect(store.openQuestions(session!.id).map((q) => q.loose)).toEqual(Array<boolean>(left).fill(true));
      store.dropOpenQuestion(session!.id, threadId);
      store.close();
    }
    store = Store.open(dbPath);
  });
});

describe('the old names of the threads a session asked its user in', () => {
  it.each([
    ['takes it from a question to the owner alone', 'Questions from ann', 'ann', 'question', ['boss'], null],
    ['keeps one of two words', 'Questions from the team', 'ann', 'question', ['boss'], 'Questions from the team'],
    ['keeps one that began with no question', 'Questions from ann', 'ann', 'status', ['boss'], 'Questions from ann'],
    ['keeps one asked of more than the owner', 'Questions from ann', 'ann', 'question', ['boss', 'ben'], 'Questions from ann'],
    ['keeps one the owner began', 'Questions from ann', 'boss', 'question', ['boss'], 'Questions from ann'],
  ])('%s, once', (_what, name, sender, kind, to, after) => {
    store.upsertPeer('boss', null, null, true, 1);
    const threadId = store.createThread(sender, 1);
    store.addDeliveries(appendMessage(threadId, { sender, kind }).id, to, 1);
    store.updateThread(threadId, { name });
    const reopen = (): void => {
      store.close();
      store = Store.open(dbPath);
    };
    store.close();
    const raw = new Database(dbPath);
    raw.pragma('user_version = 2');
    raw.close();
    store = Store.open(dbPath);
    expect(store.threadMeta(threadId)!.name).toBe(after);
    store.updateThread(threadId, { name: 'Questions from ann' });
    reopen();
    expect(store.threadMeta(threadId)!.name).toBe('Questions from ann');
  });
});

describe('what the assistant needs of a database', () => {
  const reopen = (sql: string): void => {
    store.close();
    const raw = new Database(dbPath);
    raw.exec(sql);
    raw.close();
    store = Store.open(dbPath);
  };
  const row = (sql: string): unknown => {
    const raw = new Database(dbPath);
    const found = raw.prepare(sql).get();
    raw.close();
    return found;
  };

  it('brings an old database up, with the tables of the commits', () => {
    const old = join(dir, 'old.db');
    copyFileSync(join(import.meta.dirname, 'fixtures', 'murmur-master-schema.db'), old);
    Store.open(old).close();
    const raw = new Database(old);
    expect(raw.pragma('user_version', { simple: true })).toBe(7);
    expect(raw.prepare('SELECT title, theme, titled_n, named_by, filed_by FROM threads').all()).toBeDefined();
    for (const table of ['assistant_log', 'assistant_calls', 'commits', 'commit_sessions', 'commit_refs', 'commit_open']) {
      expect(raw.prepare('SELECT COUNT(*) AS n FROM ' + table).get()).toEqual({ n: 0 });
    }
    raw.close();
  });

  it('counts a named thread the owner takes part in as named by them, once', () => {
    store.upsertPeer('boss', null, null, true, 1);
    const thread = (sender: string, to: string[]): number => {
      const id = store.createThread(sender, 1);
      store.addDeliveries(appendMessage(id, { sender }).id, to, 1);
      store.updateThread(id, { name: 'a topic' });
      return id;
    };
    const threads = [thread('boss', ['ann']), thread('ann', ['boss']), thread('ann', ['ben'])];
    const unnamed = store.createThread('boss', 1);
    appendMessage(unnamed, { sender: 'boss' });
    reopen('PRAGMA user_version = 4');
    expect([...threads, unnamed].map((id) => store.titles(id).ownName)).toEqual([true, true, false, false]);
    // A session may have given the second one its name: nobody recorded it, so only the owner changes it now.
    const core = new MurmurCore(store, { onAppend: () => undefined, onStateChange: () => undefined }, () => 1);
    expect(() => core.updateThread('ann', { threadId: threads[1]!, name: 'another' })).toThrow("counts as the owner's");
    expect(core.updateThread('ann', { threadId: threads[2]!, name: 'another' }).info.name).toBe('another');
    expect(core.updateThread('boss', { threadId: threads[1]!, name: 'another' }).info.name).toBe('another');
    reopen('UPDATE threads SET named_by = NULL');
    expect(store.titles(threads[0]!).ownName).toBe(false);
  });

  it('keeps who named and filed a thread through renames, merges and continuations', () => {
    for (const handle of ['ann', 'ben']) store.upsertPeer(handle, null, null, false, 1);
    store.createGroup('squad', 1);
    const first = store.createThread('ann', 1);
    store.updateThread(first, { name: 'n', namedBy: 'ann' });
    store.setThreadGroup(first, 'squad', 'ann');
    const next = store.createThread('ann', 2, { threadId: first, name: 'n' });
    const who = (): unknown => row('SELECT named_by, filed_by FROM threads WHERE id = ' + String(next));
    expect(who()).toEqual({ named_by: 'ann', filed_by: 'ann' });
    store.renamePeer('ann', 'anna');
    expect(who()).toEqual({ named_by: 'anna', filed_by: 'anna' });
    store.mergePeer('anna', 'ben');
    expect(who()).toEqual({ named_by: 'ben', filed_by: 'ben' });
  });

  it('finds a title for the owner alone, in the thread and in those that go on from it', () => {
    const first = store.createThread('ann', 1);
    appendMessage(first, { sender: 'ann' });
    const next = store.createThread('ann', 2, { threadId: first, name: '' });
    appendMessage(next, { sender: 'ann' });
    store.assistantChange(first, { at: 1, model: 'm', titleWas: null, title: 'Invoice Export', theme: null, group: null });
    const ids = (opts: Parameters<Store['threadList']>[2]): number[] => store.threadList(10, undefined, opts).map((t) => t.threadId).sort();
    for (const opts of [{ text: 'invoice' }, { words: ['export', 'invoice'] }]) {
      expect(ids(opts)).toEqual([]);
      expect(ids({ ...opts, titles: true })).toEqual([first, next]);
    }
  });

  it('marks the threads of a deleted group as filed by hand, and keeps who filed one before', () => {
    store.upsertPeer('boss', null, null, true, 1);
    store.createGroup('squad', 1);
    const [plain, filed] = [store.createThread('ann', 1, undefined, 'squad'), store.createThread('ann', 1)];
    store.setThreadGroup(filed, 'squad', 'ann');
    store.deleteGroup('squad');
    const by = (id: number): unknown => row('SELECT filed_by FROM threads WHERE id = ' + String(id));
    expect([by(plain), by(filed)]).toEqual([{ filed_by: 'boss' }, { filed_by: 'ann' }]);
  });

  it('logs nothing when a change changes nothing', () => {
    const id = store.createThread('ann', 1);
    store.assistantChange(id, { at: 1, model: 'm', titleWas: null, title: null, theme: 'Desk', group: null });
    expect([store.assistantChanges(5), store.titles(id).theme]).toEqual([[], 'Desk']);
  });
});

describe('the hashes a message names', () => {
  const refs = (body: string): string[] => {
    store.namesCommits = true;
    appendMessage(store.createThread('ann', 1), { sender: 'ann', body, createdAt: 1 });
    const raw = new Database(dbPath, { readonly: true });
    const found = raw.prepare('SELECT hash FROM commit_refs ORDER BY hash').all() as Array<{ hash: string }>;
    raw.close();
    return found.map((r) => r.hash);
  };

  it.each<[string, string, string[]]>([
    ['one before a full stop, once each', 'fixed in 4f2a9c1. See 4f2a9c1', ['4f2a9c1']],
    ['a whole one', 'a1'.repeat(20), ['a1'.repeat(20)]],
    ['digits or letters alone', '12345678 deadbeef', []],
    ['too short or too long', 'a1b2c3 ' + 'a1'.repeat(21), []],
    ['part of a word, a path or a file name', 'x4f2a9c1 4f2a9c1x /4f2a9c1 a.4f2a9c1 a_4f2a9c1 4f2a9c1-2 4F2A9C1', []],
  ])('keeps %s', (_what, body, want) => {
    expect(refs(body)).toEqual(want);
  });

  it('keeps at most 100 of one message with thousands', () => {
    expect(refs(Array.from({ length: 3000 }, (_, i) => 'abc' + String(10_000 + i)).join(' '))).toHaveLength(100);
  });

  const all = (): boolean => true;
  const bare = (sha: string): Parameters<Store['saveCommits']>[0][number] =>
    ({ repo: 'r', sha, title: 't', at: 1, branch: null, files: [], filesTotal: 0, checkpoint: null, sessions: [], fresh: null, cached: null });

  it('asks a session for the unfound hashes of open threads it takes part in, the newest first', () => {
    store.namesCommits = true;
    const say = (sender: string, to: string, body: string, createdAt = 10): number => {
      const id = store.createThread(sender, createdAt);
      store.addDeliveries(appendMessage(id, { sender, body, createdAt }).id, [to], createdAt);
      return id;
    };
    say('ann', 'ben', 'aaaaaa1');
    say('ben', 'ann', 'bbbbbb2 and aaaaaa1');
    say('ben', 'cid', 'cccccc3');
    say('ann', 'ben', 'dddddd4', 1);
    const [resolved, archived] = [say('ann', 'ben', 'eeeeee5'), say('ann', 'ben', 'ffffff6')];
    store.updateThread(resolved, { state: 'resolved' });
    store.updateThread(archived, { archivedAt: 2 });
    say('ann', 'ben', '1234abc');
    store.saveCommits([bare('1234abc'.padEnd(40, '0'))], null);
    expect(store.askHashes('ann', 5, all)).toEqual(['bbbbbb2', 'aaaaaa1']);
    expect(store.askHashes('ann', 5, (hash) => hash !== 'bbbbbb2')).toEqual(['aaaaaa1']);
  });

  it('counts a hash for no commit once two different ones start with it, and for one stored twice', () => {
    store.namesCommits = true;
    const named = (sha: string): number => store.refsTo(sha).length;
    const say = (body: string): void => void appendMessage(store.createThread('ann', 1), { sender: 'ann', body });
    const [one, fork, other] = ['4f2a9c1'.padEnd(40, '0'), '4f2a9c1'.padEnd(40, '0'), '4f2a9c1f'.padEnd(40, '0')];
    say('before 4f2a9c1');
    store.saveCommits([bare(one)], null);
    store.saveCommits([{ ...bare(fork), repo: 'fork' }], null);
    say('after 4f2a9c1');
    expect(named(one)).toBe(2);
    store.saveCommits([bare(other)], null);
    say('last 4f2a9c1');
    expect([named(one), named(other), store.askHashes('ann', 0, all), store.commitsByHash('4f2a9c1')]).toEqual([0, 0, [], expect.objectContaining({ length: 3 })]);
  });

  it('looks every commit, hash and verdict up through an index', () => {
    store.close();
    const raw = new Database(dbPath);
    const scans = (sql: string): string[] => (raw.prepare('EXPLAIN QUERY PLAN ' + sql).all() as Array<{ detail: string }>).map((r) => r.detail).filter((d) => /^SCAN (?!.*(USING|json_each|CONSTANT))/.test(d));
    expect([
      "SELECT DISTINCT sha FROM commits WHERE sha >= '1' AND sha < '1g'",
      'SELECT message_id FROM commit_refs WHERE sha = \'x\' AND sha != \'\'',
      "SELECT * FROM commits WHERE repo = 'r' AND checkpoint = 'c' AND title = 't'",
      "SELECT handle FROM sessions WHERE cli_session_id = 's'",
      "SELECT id FROM messages WHERE in_reply_to IN (1)",
    ].flatMap(scans)).toEqual([]);
    raw.close();
    store = Store.open(dbPath);
  });

  it('asks for the newest 100 hashes at most', () => {
    store.namesCommits = true;
    const id = store.createThread('ann', 1);
    for (let i = 0; i < 2; i += 1) appendMessage(id, { sender: 'ann', body: Array.from({ length: 70 }, (_, n) => 'ab' + String(i) + String(100_000 + n)).join(' ') });
    const got = store.askHashes('ann', 0, () => true);
    expect([got.length, got.filter((h) => h.startsWith('ab1'))]).toEqual([100, expect.objectContaining({ length: 70 })]);
  });

  it('opens a database from before the commits twice and keeps what is in it', () => {
    const id = store.createThread('ann', 1);
    appendMessage(id, { sender: 'ann', body: 'see 4f2a9c1' });
    store.close();
    const raw = new Database(dbPath);
    raw.exec('DROP TABLE commits; DROP TABLE commit_sessions; DROP TABLE commit_refs; DROP TABLE commit_open; ALTER TABLE sessions DROP COLUMN worked_at; PRAGMA user_version = 4');
    raw.close();
    store = Store.open(dbPath);
    store.close();
    store = Store.open(dbPath);
    expect([store.commitCount(), store.messageCount(id), store.fillRefs(0, 0, 10)]).toEqual([0, 1, null]);
  });
});

describe('the conversation of a message', () => {
  const read = <T>(sql: string): T[] => {
    const raw = new Database(dbPath);
    const rows = raw.prepare(sql).all() as T[];
    raw.close();
    return rows;
  };
  const roots = (): Array<{ id: number; root: number }> => read('SELECT id, root FROM messages ORDER BY id');

  it('is the message that answers nothing, down every chain and across the parts of a full thread', () => {
    const first = store.createThread('ann', 1);
    const onward = store.createThread('ann', 2, { threadId: first, name: 'x' });
    const a = appendMessage(first).id;
    const b = appendMessage(first).id;
    const reply = appendMessage(first, { inReplyTo: a, isReply: true }).id;
    const deeper = appendMessage(onward, { inReplyTo: reply, isReply: true }).id;
    expect(roots()).toEqual([{ id: a, root: a }, { id: b, root: b }, { id: reply, root: a }, { id: deeper, root: a }]);
  });

  // A database as 0.18 left it: no roots, no channels, one open question a thread.
  const asVersion5 = (): void => {
    const raw = new Database(dbPath);
    raw.exec('DROP INDEX idx_messages_root; DROP INDEX idx_messages_rootless; DROP INDEX idx_threads_direct; DROP INDEX idx_threads_general; DROP TABLE about_seen');
    for (const [table, column] of [['messages', 'root'], ['threads', 'direct'], ['threads', 'general'], ['threads', 'purpose'], ['threads', 'note'], ['threads', 'about_at']]) {
      raw.exec('ALTER TABLE ' + table + ' DROP COLUMN ' + column);
    }
    raw.exec('DROP TABLE open_questions; CREATE TABLE open_questions (session_id INTEGER NOT NULL, thread_id INTEGER NOT NULL, message_id INTEGER NOT NULL, ' +
      'fresh INTEGER NOT NULL, window INTEGER NOT NULL, PRIMARY KEY (session_id, thread_id)); PRAGMA user_version = 5');
    raw.close();
  };

  it('comes to a database of version 5 once, with its open questions, in under a second for 20,000 messages', () => {
    store.upsertPeer('boss', null, null, true, 1);
    const first = store.createThread('ann', 1);
    const onward = store.createThread('ann', 2, { threadId: first, name: 'x' });
    const own = store.createThread('ann', 3);
    const question = appendMessage(first, { sender: 'ann', kind: 'question' }).id;
    const other = appendMessage(own, { sender: 'ann', kind: 'question' }).id;
    store.close();
    // Before the 20,000: each column that goes writes the whole table again.
    asVersion5();
    const raw = new Database(dbPath);
    const insert = raw.prepare("INSERT INTO messages (thread_id, seq, sender, body, delivered_body, truncated, refs_json, mode, is_reply, in_reply_to, created_at) VALUES (?, ?, 'ann', 'b', 'b', 0, '[]', 'push', ?, ?, 1)");
    raw.transaction(() => {
      let parent = question;
      // Chains of replies, and every third one in the part that goes on.
      for (let n = 1; n <= 20_000; n += 1) {
        const asks = n % 10 === 0;
        parent = Number(insert.run(n % 3 === 0 ? onward : first, n + 1, asks ? 0 : 1, asks ? null : parent).lastInsertRowid);
      }
    })();
    // Two sessions of one name.
    for (const session of ['one', 'two']) {
      raw.prepare("INSERT INTO sessions (client, cli_session_id, handle, host_pid, host_start, started_at, updated_at) VALUES ('claude', ?, 'ann', 1, ?, 1, 1)").run(session, session);
    }
    raw.exec('INSERT INTO open_questions (session_id, thread_id, message_id, fresh, window) VALUES (1, ' +
      String(first) + ', ' + String(question) + ', 0, 0), (2, ' + String(own) + ', ' + String(other) + ', 1, 1)');
    raw.close();
    // Time of the processor: a busy machine makes everything take longer.
    const from = process.cpuUsage();
    store = Store.open(dbPath);
    const { user, system } = process.cpuUsage(from);
    expect((user + system) / 1000).toBeLessThan(1000);
    const after = [roots(), read('SELECT * FROM open_questions ORDER BY session_id')];
    expect(read('SELECT COUNT(*) AS n FROM messages m JOIN messages p ON p.id = m.in_reply_to WHERE m.root <> p.root')).toEqual([{ n: 0 }]);
    expect(read('SELECT COUNT(*) AS n FROM messages WHERE root IS NULL OR (in_reply_to IS NULL AND root <> id)')).toEqual([{ n: 0 }]);
    expect(after[1]).toEqual([
      { session_id: 1, thread_id: first, root: 0, message_id: question, fresh: 0, window: 0, loose: 1 },
      { session_id: 2, thread_id: own, root: 0, message_id: other, fresh: 1, window: 1, loose: 1 },
    ]);
    store.close();
    store = Store.open(dbPath);
    expect([roots(), read('SELECT * FROM open_questions ORDER BY session_id')]).toEqual(after);
    expect(read('PRAGMA user_version')).toEqual([{ user_version: 7 }]);
  });

  it('is filled in for what an older version wrote in between', () => {
    const id = appendMessage(store.createThread('ann', 1)).id;
    store.close();
    const raw = new Database(dbPath);
    raw.exec('UPDATE messages SET root = NULL');
    raw.close();
    store = Store.open(dbPath);
    expect(roots()).toEqual([{ id, root: id }]);
  });
});

describe('a session with a channel', () => {
  const sql = (text: string): unknown[] => {
    const raw = new Database(dbPath);
    const statement = raw.prepare(text);
    const rows = statement.reader ? statement.all() : [statement.run()];
    raw.close();
    return rows;
  };
  const channel = (handle: string): number => {
    const id = store.createThread(handle, 1);
    sql("UPDATE threads SET direct = '" + handle + "' WHERE id = " + String(id));
    sql("INSERT INTO about_seen (handle, thread_id, at) VALUES ('" + handle + "', " + String(id) + ', ' + String(id) + ')');
    return id;
  };
  const marks = (id: number): [string | undefined, true | undefined] => [store.threadMeta(id)!.direct, store.threadMeta(id)!.general];
  const seen = (): unknown[] => sql('SELECT handle, at FROM about_seen ORDER BY handle, at');

  beforeEach(() => {
    for (const handle of ['ann', 'ben']) store.upsertPeer(handle, null, null, false, 1);
  });

  it('keeps it through a rename, and through a merge into a name that has none', () => {
    const id = channel('ann');
    store.renamePeer('ann', 'anna');
    expect(marks(id)).toEqual(['anna', undefined]);
    store.mergePeer('anna', 'ben');
    expect([marks(id), seen()]).toEqual([['ben', undefined], [{ handle: 'ben', at: id }]]);
  });

  it('goes on in the target\'s when a merge finds two, and the other still counts by conversation', () => {
    const [from, into] = [channel('ann'), channel('ben')];
    store.mergePeer('ann', 'ben');
    expect([marks(from), marks(into)]).toEqual([[undefined, true], ['ben', undefined]]);
  });

  it('hands the marks of a channel, a purpose and a note to the part that goes on', () => {
    const id = channel('ann');
    sql("UPDATE threads SET general = 1, purpose = 'p', note = 'n', about_at = 7 WHERE id = " + String(id));
    const next = store.createThread('ann', 2, { threadId: id, name: '' });
    expect(store.threadMeta(next)).toMatchObject({ direct: 'ann', general: true, purpose: 'p', note: 'n' });
  });
});

describe('what has happened since in a channel or a general thread', () => {
  const mark = (id: number, set: string): void => {
    const raw = new Database(dbPath);
    raw.prepare('UPDATE threads SET ' + set + ' WHERE id = ?').run(id);
    raw.close();
  };
  // Two questions of ann wait in one thread; she and the owner then write in it.
  const two = (set: string | null): { threadId: number; asks: number[] } => {
    store.upsertPeer('boss', null, null, true, 1);
    const threadId = store.createThread('ann', 1);
    if (set !== null) mark(threadId, set);
    const asks = ['one', 'two'].map((body) => {
      const { id } = appendMessage(threadId, { sender: 'ann', kind: 'question', body });
      store.addDeliveries(id, ['boss'], 1);
      return id;
    });
    return { threadId, asks };
  };
  const answer = (threadId: number, to: number): void => {
    appendMessage(threadId, { sender: 'boss', isReply: true, inReplyTo: to });
    store.markReplied(to, 'boss', 2, 1);
  };
  const waiting = (): number[] => store.waitingOwner('boss').map((w) => w.id);

  it.each([
    ['a channel', "direct = 'ann'"],
    ['a general thread', 'general = 1'],
  ])('leaves the other question of %s open when one is answered, and lists each by itself', (_what, set) => {
    const { threadId, asks } = two(set);
    expect(store.waitingOwner('boss').map((w) => [w.conversation, w.root, w.id])).toEqual([[-asks[1]!, asks[1], asks[1]], [-asks[0]!, asks[0], asks[0]]]);
    answer(threadId, asks[0]!);
    expect([waiting(), store.openWaits('recipient', 'boss').map((w) => w.id)]).toEqual([[asks[1]], [asks[1]]]);
    // A new message of the owner answers nothing and so clears nothing.
    appendMessage(threadId, { sender: 'boss' });
    expect([waiting(), store.threadList(1)[0]!.waitsFor]).toEqual([[asks[1]], ['boss']]);
  });

  it('counts any later message of the recipient in every other thread, as before', () => {
    const { threadId, asks } = two(null);
    expect(waiting()).toEqual([asks[1]]);
    answer(threadId, asks[0]!);
    expect(waiting()).toEqual([]);
  });

  it('goes on counting by conversation into the next part of a full thread', () => {
    const { threadId, asks } = two('general = 1');
    const next = store.createThread('ann', 2, { threadId, name: '' });
    appendMessage(next, { sender: 'boss' });
    expect(waiting().sort()).toEqual(asks);
    answer(next, asks[0]!);
    expect(waiting()).toEqual([asks[1]]);
  });

  it('keeps one open question a session and conversation', () => {
    const { threadId, asks } = two("direct = 'ann'");
    for (const id of asks) store.putOpenQuestion(1, threadId, id, false, true);
    expect(store.openQuestions(1).map((q) => [q.root, q.messageId])).toEqual(asks.map((id) => [id, id]));
    store.dropOpenQuestion(1, threadId, asks[0]);
    expect(store.openQuestions(1).map((q) => q.messageId)).toEqual([asks[1]]);
  });

  it.each([
    ['a general thread', 'general = 1', false],
    ['another thread', 'general = NULL', true],
  ])('tells a session of replies in %s only for conversations it took part in', (_what, set, both) => {
    const threadId = store.createThread('ann', 1);
    mark(threadId, set);
    const sent = (sender: string, to: string[], opts: AppendOpts = {}): number => {
      const { id } = appendMessage(threadId, { sender, ...opts });
      store.addDeliveries(id, to, 1);
      return id;
    };
    const mine = sent('ann', ['ben', 'cleo']);
    const theirs = sent('ben', ['cleo']);
    store.sawThread('ann', threadId, 1);
    const inMine = sent('ben', ['cleo'], { inReplyTo: mine, isReply: true });
    const inTheirs = sent('cleo', ['ben'], { inReplyTo: theirs, isReply: true });
    expect(store.unheardReplies('ann', 0).map((m) => m.id)).toEqual(both ? [inTheirs, inMine] : [inMine]);
  });
});

describe('what the thread pages and the tree read', () => {
  const plan = (call: () => void): string[] => {
    const cache = (store as unknown as { statements: Map<string, unknown> }).statements;
    cache.clear();
    call();
    const raw = new Database(dbPath);
    try {
      return [...cache.keys()].flatMap((sql) => (raw.prepare('EXPLAIN QUERY PLAN ' + sql).all(...Array.from({ length: sql.split('?').length - 1 }, () => 1)) as Array<{ detail: string }>).map((r) => r.detail));
    } finally {
      raw.close();
    }
  };

  it('never reads all messages for the waiting list, the starting messages or the search of a general thread', () => {
    store.upsertPeer('boss', null, null, true, 1);
    const id = store.createThread('ann', 1);
    store.setLane(id, null);
    store.addDeliveries(appendMessage(id, { sender: 'ann', kind: 'question' }).id, ['boss'], 1);
    for (const call of [
      () => store.waitingOwner('boss'),
      () => { store.rootsOf(id, 100, 40); store.rootCount(id, 100); store.conversation(1); store.conversationWaits(1); },
      () => store.generalThread(null, ['ann', 'boss']),
    ]) {
      expect(plan(call).filter((d) => /^SCAN (m|messages)\b(?!.*USING)/.test(d))).toEqual([]);
    }
  });

  it('gives an empty first text for a thread that has no message yet', () => {
    const id = store.createThread('ann', 1);
    expect(store.headings([id]).get(id)).toMatchObject({ general: null, first: '' });
  });

  it('reads the tree in step with its size, up to 1,200 threads and 10,000 messages', () => {
    store.close();
    // Every thread has as many messages in the sixteenth as in the whole.
    const fill = (threads: number, messages: number, before = { threads: 0, messages: 0 }): void => {
      const raw = new Database(dbPath);
      const thread = raw.prepare('INSERT INTO threads (created_at, created_by, general) VALUES (1, ?, ?)');
      const message = raw.prepare("INSERT INTO messages (thread_id, seq, sender, body, delivered_body, truncated, refs_json, mode, is_reply, kind, created_at, root) VALUES (?, ?, 'ann', 'hello', 'hello', 0, '[]', 'push', 0, ?, ?, ?)");
      const delivery = raw.prepare("INSERT INTO deliveries (message_id, recipient, state) VALUES (?, 'ben', ?)");
      raw.transaction(() => {
        for (let t = before.threads + 1; t <= threads; t += 1) thread.run('ann', t % 2 === 0 ? 1 : null);
        for (let n = before.messages + 1; n <= messages; n += 1) {
          const [nth, added] = [n - before.messages - 1, threads - before.threads];
          message.run(before.threads + (nth % added) + 1, Math.floor(nth / added), n % 50 === 0 ? 'question' : null, n, n);
          delivery.run(n, n % 50 === 0 ? 'queued' : 'acknowledged');
        }
      })();
      raw.close();
    };
    // Time of the processor for five reads, the first one of a fresh database left out.
    const read = (): { found: MapResult; spent: number } => {
      store = Store.open(dbPath);
      const core = new MurmurCore(store, { onAppend: () => undefined, onStateChange: () => undefined }, () => 20_000);
      const found = core.map({ sinceMs: 0, tree: true });
      const from = process.cpuUsage();
      for (let i = 0; i < 5; i += 1) core.map({ sinceMs: 0, tree: true });
      const { user, system } = process.cpuUsage(from);
      return { found, spent: user + system };
    };
    fill(75, 625);
    const part = read();
    store.close();
    fill(1200, 10_000, { threads: 75, messages: 625 });
    const { found, spent } = read();
    expect([found.threads.length, found.threadsTotal]).toEqual([500, 1200]);
    // The time for 16 times the messages, so that the speed of the computer does not count, and a loose half second a read for what makes every row dearer.
    expect(spent / part.spent).toBeLessThan(24);
    expect(spent / 5 / 1000).toBeLessThan(500);
  });
});
