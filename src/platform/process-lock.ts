import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

/**
 * Take a lock that one process holds at a time. Returns its release, or null
 * while somebody else has it.
 *
 * SQLite locks the file through the system, which ends the lock together with
 * the process that holds it. So nobody ever has to decide whether the owner of
 * a lock is dead, and the file itself, which stays empty, means nothing.
 */
export function tryProcessLock(path: string): (() => void) | null {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path, { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
    return () => void db.close();
  } catch (error) {
    db.close();
    if (String((error as { code?: unknown }).code).startsWith('SQLITE_BUSY')) return null;
    throw error;
  }
}

/** The same for work that takes a moment, waiting without giving up the thread. Null after `waitMs`. */
export function waitForProcessLock(path: string, waitMs: number): (() => void) | null {
  for (const started = performance.now(); ; ) {
    const release = tryProcessLock(path);
    if (release || performance.now() - started >= waitMs) return release;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
  }
}

const POLL_MS = 5;
