import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

function normalizeValues(values: unknown[]): SQLInputValue[] {
  return values.map((value) => (value === undefined ? null : (value as SQLInputValue)));
}

function toPlainRow<T>(row: unknown): T | null {
  if (!row || typeof row !== 'object') return null;
  return { ...row } as T;
}

export interface SqliteD1Harness {
  applyMigration(path: string): void;
  close(): void;
  db: D1Database;
  sqlite: DatabaseSync;
}

export function createSqliteD1Harness(): SqliteD1Harness {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');

  const db = {
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const results: D1Result<T>[] = [];
        for (const statement of statements) {
          results.push((await statement.run<T>()) as D1Result<T>);
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    prepare(query: string) {
      const statement = sqlite.prepare(query);
      let values: SQLInputValue[] = [];

      const prepared = {
        bind(...input: unknown[]) {
          values = normalizeValues(input);
          return prepared;
        },
        async first<T>() {
          return toPlainRow<T>(statement.get(...values));
        },
        async all<T>() {
          return {
            meta: {},
            results: statement.all(...values).map((row) => toPlainRow<T>(row) as T),
            success: true,
          };
        },
        async run() {
          const result = statement.run(...values);
          return {
            meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
            results: [],
            success: true,
          };
        },
      };

      return prepared;
    },
  } as unknown as D1Database;

  return {
    applyMigration(path: string) {
      sqlite.exec(readFileSync(path, 'utf8'));
    },
    close() {
      sqlite.close();
    },
    db,
    sqlite,
  };
}
