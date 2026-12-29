/* The conversations of the threads that were opened in the tree: loaded then, and again when the thread has moved on. */
import { api } from './api.js';
import { OLD } from './rows.js';
import { state } from './state.js';

// Of two that wait for the owner in one thread, only the inbox says that one is done.
const stampOf = (t) => [t.at, t.messages, t.state, ...t.waitsFor, ...(state.inbox?.waits ?? []).map((w) => w.id)].join(' ');

/** done(): something arrived, draw again. */
export function talkStore(done) {
  const found = new Map(); // threadId to { roots, more, purpose, error, stamp, busy }

  async function load(t, before) {
    const entry = found.get(t.threadId) ?? {};
    found.set(t.threadId, Object.assign(entry, { busy: true, stamp: stampOf(t), error: null }));
    try {
      const page = await api('/api/thread?roots=1&threadId=' + t.threadId + (before === undefined ? '' : '&before=' + before));
      if (!page.roots) throw new Error(OLD);
      merge(entry, page, before !== undefined);
    } catch (e) {
      entry.error = e.message;
    }
    entry.busy = false;
    done();
  }
  return {
    get: (threadId) => found.get(threadId),
    ensure(t) {
      const entry = found.get(t.threadId);
      if (!entry || (!entry.busy && entry.stamp !== stampOf(t))) load(t);
    },
    earlier(t) {
      const entry = found.get(t.threadId);
      if (!entry.busy) load(t, Math.min(...entry.roots.map((r) => r.seq)));
    },
    retry(t) {
      load(t);
    },
  };
}

/** The newest page again keeps the earlier ones that were asked for. */
// shortcut: an earlier page is not read again, so who waits there is as old as its loading; open the page anew to refresh.
function merge(entry, page, older) {
  const oldest = Math.min(...page.roots.map((r) => r.seq));
  const fresh = new Set(page.roots.map((r) => r.id));
  const kept = (entry.roots ?? []).filter((r) => !fresh.has(r.id) && (older || r.seq < oldest));
  if (older || !kept.length) entry.more = page.moreRoots ?? 0;
  entry.roots = [...kept, ...page.roots].sort((a, b) => b.seq - a.seq);
  entry.purpose = page.purpose;
}
