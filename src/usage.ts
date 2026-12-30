import Database from 'better-sqlite3';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { LineReader, dayOf, type UsageDay, type UsageMessage, type UsageRecord, type UsageReport, type UsageResult } from './protocol.js';

const CHUNK_BYTES = 1024 * 1024;

// A zcode record's path: this, then its database.
export const ZCODE_DB = 'zcode-db:';

// Every request of the session that started :id and of all its children. Numbers and ids only.
const ZCODE_REQUESTS = `
  WITH RECURSIVE
    up(id) AS (SELECT :id UNION SELECT s.parent_id FROM session s JOIN up ON s.id = up.id WHERE s.parent_id IS NOT NULL),
    root(id) AS (SELECT id FROM up WHERE NOT EXISTS (SELECT 1 FROM session s WHERE s.id = up.id AND s.parent_id IS NOT NULL) LIMIT 1),
    tree(id) AS (SELECT id FROM root
      UNION SELECT s.id FROM session s JOIN tree ON s.parent_id = tree.id
      UNION SELECT l.child_session_id FROM session_task_link l JOIN tree ON l.parent_session_id = tree.id)
  SELECT m.session_id AS session, m.model_id AS model, m.completed_at AS at, m.input_tokens AS input, m.output_tokens AS output,
    m.cache_read_input_tokens AS read, m.cache_creation_input_tokens AS write, m.provider_total_tokens AS total, root.id AS root
  FROM model_usage m, root WHERE m.session_id IN tree ORDER BY m.rowid`;

interface ZcodeRow {
  session: string; model: unknown; at: unknown; input: unknown; output: unknown; read: unknown; write: unknown; total: unknown; root: string;
}

// The fields read from either CLI's lines. Another program writes them, so no value is certain.
interface Entry {
  type?: string;
  subtype?: string;
  timestamp?: unknown;
  message?: {
    id: string;
    model?: unknown;
    usage?: { input_tokens?: unknown; cache_creation_input_tokens?: unknown; cache_read_input_tokens?: unknown; output_tokens?: unknown } | null;
  };
  payload?: {
    type?: string;
    model?: unknown;
    session_id?: string;
    info?: {
      total_token_usage?: { total_tokens?: unknown } | null;
      last_token_usage?: { total_tokens?: unknown; cached_input_tokens?: unknown; input_tokens?: unknown } | null;
    } | null;
  };
}

interface FileState {
  offset: number; // the byte after the last whole line read
  counted: boolean;
  total: number; // Codex: the last total counted
}

function count(value: unknown): number {
  return Number.isSafeInteger(value) ? Math.max(0, value as number) : 0;
}

function parse(line: string): Entry | null {
  try {
    return JSON.parse(line) as Entry;
  } catch {
    return null;
  }
}

// The whole lines after `from`, a chunk at a time, each with the offset that follows them.
async function* linesFrom(path: string, from: number): AsyncGenerator<{ lines: string[]; end: number }> {
  const file = await open(path).catch(() => null);
  if (!file) return;
  try {
    if ((await file.stat()).size <= from) return;
    const buffer = Buffer.alloc(CHUNK_BYTES);
    const decoder = new StringDecoder('utf8');
    const reader = new LineReader();
    let position = from;
    let end = from;
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, CHUNK_BYTES, position);
      if (bytesRead === 0) return;
      const chunk = buffer.subarray(0, bytesRead);
      const newline = chunk.lastIndexOf('\n');
      if (newline !== -1) end = position + newline + 1;
      position += bytesRead;
      yield { lines: reader.feed(decoder.write(chunk)), end };
    }
  } finally {
    await file.close();
  }
}

function timeOf(timestamp: unknown): number {
  return typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
}

async function filesUnder(dir: string): Promise<string[]> {
  const names = await readdir(dir, { recursive: true }).catch(() => []);
  return names.map((name) => join(dir, name));
}

export class UsageReader {
  // Null for a CLI whose record murmur cannot read. intro: characters of murmur's own text in each context.
  static for(record: UsageRecord, intro: number): UsageReader | null {
    return ['claude', 'codex', 'zcode'].includes(record.client) ? new UsageReader(record, intro) : null;
  }

  readonly id: string;
  private model: string | null = null;
  private born: number | undefined; // Claude: answers older than this are left out
  // The tokens in the newest answer of the main record: 0 from a compaction until the next one, null before the first.
  private context: number | null = null;
  private compactedAt = -Infinity;
  private reading: Promise<UsageReport> | null = null;
  private readonly files = new Map<string, FileState>();
  private readonly days = new Map<string, UsageDay>();
  private readonly seen = new Map<string, number>(); // Claude message id to the fresh tokens counted
  private readonly sessions = new Map<string, string | null>(); // Codex: rollout path to session_id
  private root: string | undefined; // zcode: the session that started this one, or itself

  private constructor(private readonly record: UsageRecord, private readonly intro: number) {
    this.id = record.id;
  }

  // Totals since the record began. Files are read on from the last call, a database from its start.
  read(): Promise<UsageReport> {
    // Two passes over the same offsets would count a Codex step twice.
    this.reading ??= this.readAdded().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async readAdded(): Promise<UsageReport> {
    if (this.record.client === 'zcode') this.zcodeRows();
    else await this.readFiles();
    const days = [...this.days.values()].sort((a, b) => a.day.localeCompare(b.day));
    // A child names the record of the session that started it, so the same tokens are stored once.
    return { record: this.root ?? this.id, model: this.model, days: days.map((day) => ({ ...day })), ...(this.context === null ? {} : { context: this.context }) };
  }

  private async readFiles(): Promise<void> {
    const main = this.record.path;
    const claude = this.record.client === 'claude';
    const paths = claude ? await this.claudeFiles() : [main, ...(await this.rollouts())];
    for (const path of paths) {
      const file = this.files.get(path) ?? { offset: 0, counted: false, total: 0 };
      this.files.set(path, file);
      for await (const { lines, end } of linesFrom(path, file.offset)) {
        for (const line of lines) {
          if (claude) this.claudeLine(line, file, path === main);
          else this.codexLine(line, file, path === main);
        }
        file.offset = end;
      }
    }
  }

  // Read only and closed after each look. A database that is missing, locked or of another shape adds nothing.
  private zcodeRows(): void {
    let db: Database.Database | undefined;
    try {
      db = new Database(this.record.path.slice(ZCODE_DB.length), { readonly: true, fileMustExist: true, timeout: 100 });
      // A row is filled in when its request ends, maybe after later rows: nothing is kept from the last look.
      const rows = db.prepare(ZCODE_REQUESTS).all({ id: this.id }) as ZcodeRow[];
      this.days.clear();
      this.files.clear();
      for (const row of rows) this.zcodeRow(row);
    } catch {
      // the next look tries again
    } finally {
      db?.close();
    }
  }

  private zcodeRow(row: ZcodeRow): void {
    this.root = row.root;
    const [input, output, read, write] = [count(row.input), count(row.output), count(row.read), count(row.write)];
    // The input holds what was read from the cache, unless the provider's total counts the cache beside it.
    const beside = read + write > 0 && row.total === input + output + read + write;
    const fresh = (beside ? input + write : Math.max(0, input - read)) + output;
    if (fresh + read === 0 || typeof row.at !== 'number') return;
    if (row.session === row.root && typeof row.model === 'string') this.model = row.model;
    const file = this.files.get(row.session) ?? { offset: 0, counted: false, total: 0 };
    this.files.set(row.session, file);
    this.add(file, new Date(row.at).toISOString(), fresh, read);
  }

  private async creationTime(): Promise<number | undefined> {
    const info = await stat(this.record.path).catch(() => null);
    if (!info) return undefined;
    // Without a creation time Node reports the last change, which would leave out everything.
    return info.birthtimeMs < info.ctimeMs ? info.birthtimeMs : -Infinity;
  }

  private async claudeFiles(): Promise<string[]> {
    // A forked session's record starts with copies of its parent's answers, stamped before the file was created.
    this.born ??= await this.creationTime();
    const files = await filesUnder(join(this.record.path.replace(/\.jsonl$/, ''), 'subagents'));
    const subagents = files.filter((path) => path.endsWith('.jsonl')).sort();
    // Not read before its creation time is known: the file may appear in between.
    return this.born === undefined ? subagents : [this.record.path, ...subagents];
  }

  // Later rollouts of the same session: its subagents.
  private async rollouts(): Promise<string[]> {
    const parts = this.record.path.split(sep);
    const root = parts.lastIndexOf('sessions');
    if (root === -1) return [];
    const own = await this.sessionOf(this.record.path);
    if (own === null) return [];
    const found: string[] = [];
    for (const path of (await filesUnder(parts.slice(0, root + 1).join(sep))).sort()) {
      const name = basename(path);
      if (!name.startsWith('rollout-') || !name.endsWith('.jsonl') || name <= basename(this.record.path)) continue;
      if ((await this.sessionOf(path)) === own) found.push(path);
    }
    return found;
  }

  private async sessionOf(path: string): Promise<string | null> {
    const known = this.sessions.get(path);
    if (known !== undefined) return known;
    for await (const { lines } of linesFrom(path, 0)) {
      if (lines[0] === undefined) continue;
      const id = parse(lines[0])?.payload?.session_id ?? null;
      this.sessions.set(path, id);
      return id;
    }
    return null; // no whole first line yet: ask again next time
  }

  private claudeLine(line: string, file: FileState, main: boolean): void {
    const compacted = main && line.includes('"compact_boundary"');
    if (!compacted && !line.includes('"usage"')) return;
    const entry = parse(line);
    if (compacted && entry?.type === 'system' && entry.subtype === 'compact_boundary') {
      // A forked session's copies are older than its file.
      if (timeOf(entry.timestamp) >= this.born!) this.compacted(entry.timestamp);
      return;
    }
    const message = entry?.message;
    const usage = message?.usage;
    if (entry?.type !== 'assistant' || !message || !usage) return;
    if (main && typeof message.model === 'string' && message.model !== '<synthetic>') this.model = message.model;
    const fresh = count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.output_tokens);
    const context = count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.cache_read_input_tokens);
    if (main && !(timeOf(entry.timestamp) < this.born!)) this.holds(entry.timestamp, context);
    // Older versions finished output_tokens on a later line: only the increase is added then.
    const counted = this.seen.get(message.id);
    if ((counted !== undefined && fresh <= counted) || (main && timeOf(entry.timestamp) < this.born!)) return;
    const added = counted === undefined
      ? this.add(file, entry.timestamp, fresh, count(usage.cache_read_input_tokens))
      : this.add(file, entry.timestamp, fresh - counted, 0, false);
    if (added) this.seen.set(message.id, fresh);
  }

  private codexLine(line: string, file: FileState, main: boolean): void {
    const compacted = main && line.includes('"compacted"');
    if (!compacted && !line.includes('"token_count"') && !line.includes('"turn_context"')) return;
    const entry = parse(line);
    if (compacted && entry?.type === 'compacted') {
      this.compacted(entry.timestamp);
      return;
    }
    const payload = entry?.payload;
    if (main && entry?.type === 'turn_context' && typeof payload?.model === 'string') this.model = payload.model;
    const info = payload?.info;
    if (payload?.type !== 'token_count' || !info) return;
    const total = info.total_token_usage?.total_tokens;
    const last = info.last_token_usage;
    if (!Number.isSafeInteger(total) || !last || total === file.total) return;
    const cached = count(last.cached_input_tokens);
    // Its input holds what came from the cache.
    if (main) this.holds(entry?.timestamp, count(last.input_tokens));
    if (this.add(file, entry?.timestamp, Math.max(0, count(last.total_tokens) - cached), cached)) file.total = total as number;
  }

  private compacted(timestamp: unknown): void {
    const day = this.dayAt(timestamp);
    if (day === null) return;
    day.compactions = (day.compactions ?? 0) + 1;
    this.context = 0;
    this.compactedAt = timeOf(timestamp);
  }

  // An answer from before the compaction says nothing of what the context holds now.
  private holds(timestamp: unknown, context: number): void {
    if (context > 0 && !(timeOf(timestamp) < this.compactedAt)) this.context = context;
  }

  // Null for a line without a time.
  private dayAt(timestamp: unknown): UsageDay | null {
    const at = timeOf(timestamp);
    if (Number.isNaN(at)) return null;
    const key = dayOf(at);
    const day = this.days.get(key) ?? { day: key, fresh: 0, cached: 0, intro: 0 };
    this.days.set(key, day);
    return day;
  }

  // False, and nothing added, for a line without a time.
  private add(file: FileState, timestamp: unknown, fresh: number, cached: number, first = true): boolean {
    const day = this.dayAt(timestamp);
    if (day === null) return false;
    day.fresh += fresh;
    day.cached += cached;
    if (first) {
      if (!file.counted) day.intro += this.intro;
      file.counted = true;
    }
    return true;
  }
}

// Sends the broker the totals of this session's record, and follows it to the next one.
export class UsageReporter {
  private reader: UsageReader | null = null;
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly request: (msg: Omit<UsageMessage, 'v' | 'id'>) => Promise<UsageResult>, private readonly intro: number) {}

  // Never rejects: what failed is tried again by the next call, with full totals.
  report(): Promise<void> {
    this.last = this.last.then(() => this.send()).catch(() => {});
    return this.last;
  }

  private async send(): Promise<void> {
    // Totals that cannot be read or are refused must not stop the question, or the next record is never found.
    const { record } = await this.totals()
      .then((report) => this.request({ type: 'usage', ...(report ? { report } : {}) }))
      .catch(() => this.request({ type: 'usage' }));
    if (record === null || record.id === this.reader?.id) return;
    this.reader = UsageReader.for(record, this.intro);
    const next = await this.totals();
    if (next) await this.request({ type: 'usage', report: next });
  }

  // Undefined while there is nothing to count.
  private async totals(): Promise<UsageReport | undefined> {
    const report = await this.reader?.read();
    return report?.days.length ? report : undefined;
  }
}
