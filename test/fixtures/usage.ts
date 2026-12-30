import Database from 'better-sqlite3';

// The stored counts, read from the file itself and apart from the Store.
export function usageRows(dbPath: string): { served: Record<string, unknown>[]; spent: Record<string, unknown>[] } {
  const db = new Database(dbPath, { readonly: true });
  try {
    return {
      served: db.prepare('SELECT * FROM usage_served ORDER BY day, handle, kind').all() as Record<string, unknown>[],
      // A day without a compaction reads as before.
      spent: (db.prepare('SELECT * FROM usage_spent ORDER BY record, day').all() as Record<string, unknown>[])
        .map(({ compactions, ...row }) => (compactions === 0 ? row : { ...row, compactions })),
    };
  } finally {
    db.close();
  }
}

// One line of a Claude Code record.
export function claudeAnswer(a: { id: string; at: string; input: number; write: number; read: number; output: number; model: string; text?: string }): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: a.at,
    message: {
      id: a.id,
      model: a.model,
      content: [{ type: 'text', text: a.text ?? 'ok' }],
      usage: { input_tokens: a.input, cache_creation_input_tokens: a.write, cache_read_input_tokens: a.read, output_tokens: a.output },
    },
  });
}

// One token_count line of a Codex rollout; total is the file's running total.
export function codexStep(s: { at: string; last: { total: number; cached: number; input?: number }; total: number }): string {
  return JSON.stringify({
    timestamp: s.at,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { total_tokens: s.total },
        last_token_usage: { total_tokens: s.last.total, cached_input_tokens: s.last.cached, input_tokens: s.last.input },
      },
    },
  });
}

// One request of a zcode session, as its database keeps it: the input holds what was read from the cache.
export interface ZcodeRequest { session: string; at?: number; model?: string; input?: number; output?: number; reasoning?: number; read?: number; write?: number; total?: number | null }

// An invented zcode database with the tables and columns the reader asks for; called again, it adds to it.
export function zcodeDb(path: string, add: { sessions?: Array<[string, string?]>; links?: Array<[string, string]>; requests?: ZcodeRequest[] }): void {
  const db = new Database(path);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT);
      CREATE TABLE IF NOT EXISTS session_task_link (parent_session_id TEXT, child_session_id TEXT);
      CREATE TABLE IF NOT EXISTS model_usage (session_id TEXT, model_id TEXT, completed_at INTEGER, input_tokens INTEGER, output_tokens INTEGER,
        reasoning_tokens INTEGER, cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER, provider_total_tokens INTEGER)`);
    for (const [id, parent] of add.sessions ?? []) db.prepare('INSERT INTO session (id, parent_id) VALUES (?, ?)').run(id, parent ?? null);
    for (const link of add.links ?? []) db.prepare('INSERT INTO session_task_link VALUES (?, ?)').run(...link);
    for (const r of add.requests ?? []) {
      const { input = 0, output = 0, read = 0 } = r;
      db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(r.session, r.model ?? 'glm', r.at === undefined ? new Date(2026, 11, 22, 12).getTime() : r.at,
        input, output, r.reasoning ?? 0, r.write ?? 0, read, r.total === undefined ? input + output : r.total);
    }
  } finally {
    db.close();
  }
}
