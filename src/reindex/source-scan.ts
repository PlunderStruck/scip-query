import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { listProjectFiles } from '../platform/project-listing.js';
import type { IndexedFile } from '../storage/index-record.js';

export interface SourceScan {
  /** Every file of the project, whether or not it is an input. */
  listed: ReadonlySet<string>;
  /** Every input as it is now. */
  files: Map<string, IndexedFile>;
  /** Inputs that are new or whose text differs from what the index was built from. */
  edited: string[];
  /** Inputs the index was built from that are gone. */
  removed: string[];
  /** Inputs whose times differ although their text does not. */
  touched: string[];
}

type Comparison = Omit<SourceScan, 'listed'>;

/** Files examined before giving the listing process a turn to deliver output. */
const TURN_FILES = 500;
/** A file written this shortly before it was examined could change again without its times moving. */
const TIMESTAMP_GRAIN_MS = 50;

/**
 * Compare the project's files with the ones an index was built from. Reads only
 * files whose size or times moved, so an unchanged project costs one listing
 * and one `stat` per file.
 *
 * `isInput` picks files by name. Files already recorded are compared whether or
 * not it picks them, which covers inputs git ignores.
 */
export async function scanSources(
  root: string,
  recorded: ReadonlyMap<string, IndexedFile>,
  isInput: (path: string) => boolean,
  listing: Iterable<string> | Promise<Iterable<string>> = listProjectFiles(root),
): Promise<SourceScan> {
  const scan: Comparison = { files: new Map(), edited: [], removed: [], touched: [] };
  // Most files are known already, so they can be examined while git lists the project.
  let examined = 0;
  for (const [path, before] of recorded) {
    examine(root, path, before, scan);
    if (++examined % TURN_FILES === 0) await nextTurn();
  }
  const listed = new Set(await listing);
  for (const path of listed) {
    if (recorded.has(path) || !isInput(path)) continue;
    examine(root, path, undefined, scan);
    if (++examined % TURN_FILES === 0) await nextTurn();
  }
  return { listed, ...scan };
}

/** Files as they are now, leaving out those that cannot be read. */
export function readFileStates(root: string, paths: Iterable<string>): IndexedFile[] {
  const found: Comparison = { files: new Map(), edited: [], removed: [], touched: [] };
  for (const path of paths) examine(root, path, undefined, found);
  return [...found.files.values()];
}

/** Files that no longer match an earlier scan. */
export function changedSince(root: string, files: Iterable<IndexedFile>): IndexedFile[] {
  return [...files].filter((file) => {
    const now = stat(join(root, file.path));
    return !now || !sameStat(file, now);
  });
}

function examine(root: string, path: string, before: IndexedFile | undefined, scan: Comparison): void {
  const file = join(root, path);
  const now = stat(file);
  if (!now) {
    if (before) scan.removed.push(path);
    return;
  }
  if (before?.hash && sameStat(before, now)) {
    scan.files.set(path, before);
    return;
  }
  const hash = contentHash(file);
  if (hash === null) {
    if (before) scan.removed.push(path);
    return;
  }
  scan.files.set(path, { path, hash, ...settled(now) });
  if (before?.hash !== hash) scan.edited.push(path);
  else scan.touched.push(path);
}

interface FileStat {
  size: number;
  modified: number;
  changed: number;
}

function stat(file: string): FileStat | null {
  const found = statSync(file, { throwIfNoEntry: false });
  return found?.isFile() ? { size: found.size, modified: found.mtimeMs, changed: found.ctimeMs } : null;
}

const sameStat = (left: FileStat, right: FileStat): boolean =>
  left.size === right.size && left.modified === right.modified && left.changed === right.changed;

/** Times that never match, for a file too fresh to trust them; its text is read again next time. */
const settled = (now: FileStat): FileStat =>
  Date.now() - Math.max(now.modified, now.changed) < TIMESTAMP_GRAIN_MS ? { ...now, modified: 0, changed: 0 } : now;

function contentHash(file: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}
