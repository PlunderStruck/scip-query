import { existsSync, renameSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { readIndexRecord } from '../storage/index-record.js';
import { openIndexForReading } from '../storage/open-index.js';

/** Copy an index another process may be using or updating. */
export async function copyIndexDatabase(from: string, to: string): Promise<void> {
  const source = openIndexForReading(from);
  try {
    await source.backup(to, { progress: () => WHOLE_DATABASE });
  } finally {
    source.close();
  }
}

/** Put a freshly built index in place of the one at `path`, whose readers keep what they had. */
export async function publishIndexDatabase(built: string, path: string): Promise<void> {
  if (!swapIndexDatabase(built, path)) {
    // Others are reading it, so its content is replaced through SQLite, which takes several times as long.
    await copyIndexDatabase(built, path);
  }
  closeSharedDatabase(new Database(path));
}

/** Give the new file the name of the old one, unless somebody reads that. tests/models/index-file.tla.ts checks this. */
function swapIndexDatabase(built: string, path: string): boolean {
  const alone = isReplaceable(path) ? openAlone(path) : undefined;
  if (alone === null) return false;
  try {
    const db = new Database(built);
    db.pragma('journal_mode = WAL');
    db.close();
    if (!alone) for (const leftover of ['-wal', '-shm', '-journal']) rmSync(path + leftover, { force: true });
    // Windows replaces no file that is open, not even one its replacer opened.
    if (process.platform === 'win32') alone?.close();
    renameSync(built, path);
    return true;
  } catch (error) {
    if (process.platform === 'win32' && alone && isInUse(error)) return false;
    throw error;
  } finally {
    alone?.close();
  }
}

const isInUse = (error: unknown): boolean =>
  ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '');

/**
 * Lock out everyone else, or `null` when somebody has the database open. A
 * reader that opens the file now waits for the lock, and then reads the old
 * file to its end even though another one has its name.
 */
function openAlone(path: string): Database.Database | null {
  const db = new Database(path, { timeout: 0 });
  try {
    db.pragma('locking_mode = EXCLUSIVE');
    if (db.pragma('journal_mode = DELETE', { simple: true }) === 'delete') return db;
  } catch {
    // Busy.
  }
  db.close();
  return null;
}

/** Pages copied per step. Any number past the file's size copies it in one. */
const WHOLE_DATABASE = 2 ** 31 - 1;

/** Whether an index of ours is there, as opposed to nothing, another program's database or a damaged file. */
function isReplaceable(path: string): boolean {
  if (!existsSync(path)) return false;
  let db;
  try {
    db = new Database(path);
    return readIndexRecord(db) !== null;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/**
 * Close a connection that may have written. SQLite deletes the write-ahead log
 * when a writer is last to leave, and without one a process that cannot write
 * to the folder cannot read the database either, so a reader leaves last.
 */
export function closeSharedDatabase(db: Database.Database): void {
  if (db.inTransaction) db.exec('ROLLBACK');
  db.pragma('wal_checkpoint(PASSIVE)');
  const last = new Database(db.name, { readonly: true });
  last.prepare('SELECT 1 FROM sqlite_master').get();
  db.close();
  last.close();
}
