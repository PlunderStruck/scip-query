import Database from 'better-sqlite3';

/**
 * Open an index to read it. A process killed in the middle of a change leaves a
 * journal to undo that change with, which takes somebody who may write.
 */
export function openIndexForReading(path: string): Database.Database {
  try {
    return opened(path);
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'SQLITE_READONLY_ROLLBACK') throw error;
    const db = new Database(path, { fileMustExist: true });
    db.pragma('schema_version');
    db.close();
    return opened(path);
  }
}

function opened(path: string): Database.Database {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    db.pragma('schema_version');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
