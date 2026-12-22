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
