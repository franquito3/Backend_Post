import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class SqliteDatabase {
  public readonly raw: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }

    this.raw = new DatabaseSync(dbPath);
    // Optimizaciones recomendadas para SQLite offline-first con concurrencia local
    this.raw.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
    `);
  }

  /**
   * Ejecuta una transaccion con bloqueo inmediato (BEGIN IMMEDIATE).
   * Critico para correlativos atomicos sin saltos ni duplicados bajo concurrencia.
   */
  public withImmediateTransaction<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // Ignorar si la transaccion ya fue revertida
      }
      throw error;
    }
  }

  public close(): void {
    this.raw.close();
  }
}
