import Database from 'better-sqlite3';

// The stored counts, read from the file itself and apart from the Store.
export function usageRows(dbPath: string): { served: Record<string, unknown>[]; spent: Record<string, unknown>[] } {
  const db = new Database(dbPath, { readonly: true });
  try {
    return {
      served: db.prepare('SELECT * FROM usage_served ORDER BY day, handle, kind').all() as Record<string, unknown>[],
      spent: db.prepare('SELECT * FROM usage_spent ORDER BY record, day').all() as Record<string, unknown>[],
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
export function codexStep(s: { at: string; last: { total: number; cached: number }; total: number }): string {
  return JSON.stringify({
    timestamp: s.at,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { total_tokens: s.total },
        last_token_usage: { total_tokens: s.last.total, cached_input_tokens: s.last.cached },
      },
    },
  });
}
