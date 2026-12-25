import { statSync } from 'node:fs';
import type Database from 'better-sqlite3';
import type { ScipQueryConfig } from '../domain/types.js';
import { normalizeSafeProjectRelativePath } from '../domain/path-normalization.js';
import { type IndexRecord, readIndexRecord } from './index-record.js';
import { openIndexForReading } from './open-index.js';
import { symbolHash } from './symbol-hash.js';

/** The published state of the index a reader sees, however long it stays open. */
interface IndexSnapshot {
  /** Changes whenever rows change, so it can key anything derived from them. */
  identity: string;
  databasePath: string;
  /** `null` for a database some other program made. */
  record: IndexRecord | null;
}

const READER_PRAGMAS = [
  'busy_timeout = 5000',
  'query_only = ON',
  'temp_store = MEMORY',
  'cache_size = -64000',
  'mmap_size = 268435456',
] as const;

/** Values in groups small enough for the parameters of one statement. */
export function* batches<T>(values: readonly T[], size = 750): Generator<readonly T[]> {
  for (let start = 0; start < values.length; start += size) yield values.slice(start, start + size);
}

/**
 * Thin wrapper around better-sqlite3 with a pre-configured connection
 * and helper methods for the index schema, which is the same for every
 * source language.
 *
 * One read transaction stays open for the reader's lifetime, so an update
 * another process commits meanwhile cannot mix into its answers.
 *
 * Tables:
 *   documents             — indexed files (id, language, relative_path)
 *   global_symbols        — all symbols (id, symbol, hash, display_name, documentation), looked up through {@link symbolIds}
 *   defn_enclosing_ranges — definition locations (document_id, symbol_id, start/end line/char)
 *   mentions              — references & definitions (chunk_id, symbol_id, role)
 *   chunks                — code segments (document_id, chunk_index, start/end line, occurrences)
 */
export class ScipDatabase {
  readonly config: ScipQueryConfig;
  readonly generation: IndexSnapshot;
  private readonly connection: Database.Database;
  private readonly statements = new Map<string, Database.Statement<unknown[]>>();

  constructor(config: ScipQueryConfig) {
    this.config = config;
    this.connection = openIndexForReading(config.dbPath);
    try {
      for (const pragma of READER_PRAGMAS) this.connection.pragma(pragma);
      this.connection.exec('BEGIN');
      this.generation = indexSnapshot(this.connection, config.dbPath);
    } catch (error) {
      this.connection.close();
      throw error;
    }
  }

  /** Build SQL symbol exclusions for the given global_symbols alias */
  symbolNoiseFor(alias: string): string {
    return `AND ${alias}.symbol NOT LIKE '%().(%' AND ${alias}.symbol NOT LIKE '%typeLiteral%'`;
  }

  /** The ids of the symbols among these that the index knows, by symbol. */
  symbolIds(symbols: Iterable<string>): Map<string, number> {
    const wanted = new Set(symbols);
    const hashes = JSON.stringify(Array.from(wanted, symbolHash));
    const rows = this.all<{ id: number; symbol: string }>(
      'SELECT g.id, g.symbol FROM json_each(?) wanted CROSS JOIN global_symbols g ON g.hash = wanted.value',
      hashes,
    );
    return new Map(rows.filter(({ symbol }) => wanted.has(symbol)).map(({ id, symbol }) => [symbol, id]));
  }

  /** Run a raw SQL query and return all rows */
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    return this.statement(sql).all(...params) as T[];
  }

  /** Run a raw SQL query and hand out its rows one by one, for those that are too many to hold at once. */
  each<T = Record<string, unknown>>(sql: string, ...params: unknown[]): IterableIterator<T> {
    return this.connection.prepare<unknown[]>(sql).iterate(...params) as IterableIterator<T>;
  }

  /** Run a raw SQL query and return the first row */
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    return this.statement(sql).get(...params) as T | undefined;
  }

  close(): void {
    this.connection.close();
  }

  private statement(sql: string): Database.Statement<unknown[]> {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.connection.prepare<unknown[]>(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
}

function indexSnapshot(db: Database.Database, databasePath: string): IndexSnapshot {
  const record = readIndexRecord(db);
  if (record) return { identity: record.identity, databasePath, record };
  assertSafeDocumentPaths(db);
  const { dev, ino, size, mtimeMs } = statSync(databasePath);
  return { identity: `file:${dev}:${ino}:${size}:${mtimeMs}`, databasePath, record: null };
}

/** Our own indexers only store paths inside the project. */
function assertSafeDocumentPaths(db: Database.Database): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'documents'").get()) return;
  for (const path of db.prepare('SELECT relative_path FROM documents').pluck().iterate())
    normalizeSafeProjectRelativePath(path as string);
}
