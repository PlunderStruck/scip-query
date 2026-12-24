import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { LastRefreshMetadata, SupportedLanguage } from '../domain/types.js';

/** Raise when the tables, or what the indexers write into them, change. Older indexes are then rebuilt. */
export const INDEX_FORMAT = 12;

/** What the rows of an index describe, stored beside them and written in the same transaction. */
export interface IndexRecord {
  /** Changes whenever rows change. */
  identity: string;
  format: number;
  /** Version of the engine that indexed the TypeScript and JavaScript files. */
  engine: string;
  updatedAt: string;
  settings: IndexSettings;
  languages: IndexedLanguage[];
  /** Files the engine read although their names alone do not show it, such as what a tsconfig extends. */
  engineInputs: string[];
  /** Those of them that are documents, such as a JSON file another file imports. */
  unlisted: string[];
  /** Files whose declarations reach files that do not import them, in the order they count. */
  speakers: GlobalSpeaker[];
  /** When each folder of installed packages last changed. */
  packageFolders: Record<string, number>;
  lastRefresh: LastRefreshMetadata;
}

export interface GlobalSpeaker {
  path: string;
  /** Number of the configuration the engine reads it with. */
  config: number;
}

/** Configuration that decides what gets indexed. */
export interface IndexSettings {
  /** `null` detects languages from the files present. */
  languages: SupportedLanguage[] | null;
  clojureConfigPath: string | null;
}

export interface IndexedLanguage {
  language: SupportedLanguage;
  /** How long its indexer took last time. */
  durationMs: number;
  /** Why its indexer last produced nothing. */
  failure?: string;
  /** Its rows are left from before the failure. */
  outdated?: true;
}

/** One input of the index, as it was when indexed. */
export interface IndexedFile {
  path: string;
  /** SHA-256 of the content; `null` when the file changed while it was being indexed. */
  hash: string | null;
  size: number;
  /** Modification and status-change times, in milliseconds. */
  modified: number;
  changed: number;
}

export const INDEX_RECORD_TABLES = `
CREATE TABLE index_record (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  identity TEXT NOT NULL,
  record TEXT NOT NULL
);
CREATE TABLE project_files (
  path TEXT PRIMARY KEY,
  hash TEXT,
  size INTEGER NOT NULL,
  modified REAL NOT NULL,
  changed REAL NOT NULL
) WITHOUT ROWID;`;

export const newIndexIdentity = (): string => randomUUID();

export function writeIndexRecord(db: Database.Database, { identity, ...record }: IndexRecord): void {
  db.prepare('INSERT OR REPLACE INTO index_record (id, identity, record) VALUES (1, ?, ?)').run(
    identity,
    JSON.stringify(record),
  );
}

/** `null` for a database some other program made. */
export function readIndexRecord(db: Database.Database): IndexRecord | null {
  if (!hasIndexRecord(db)) return null;
  const row = db.prepare('SELECT identity, record FROM index_record WHERE id = 1').get() as
    | { identity: string; record: string }
    | undefined;
  return row ? { identity: row.identity, ...(JSON.parse(row.record) as Omit<IndexRecord, 'identity'>) } : null;
}

export function writeIndexedFiles(db: Database.Database, files: Iterable<IndexedFile>): void {
  const write = db.prepare(
    'INSERT OR REPLACE INTO project_files (path, hash, size, modified, changed) VALUES (?, ?, ?, ?, ?)',
  );
  for (const { path, hash, size, modified, changed } of files) write.run(path, hash, size, modified, changed);
}

export function readIndexedFiles(db: Database.Database): Map<string, IndexedFile> {
  const files = db.prepare('SELECT path, hash, size, modified, changed FROM project_files').all() as IndexedFile[];
  return new Map(files.map((file) => [file.path, file]));
}

const hasIndexRecord = (db: Database.Database): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'index_record'").get() !== undefined;
