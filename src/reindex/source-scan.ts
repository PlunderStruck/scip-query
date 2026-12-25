import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { isSourcePath } from '../domain/project-input.js';
import { listProjectFiles } from '../platform/project-listing.js';
import type { IndexedFile } from '../storage/index-record.js';

interface FileStat {
  size: number;
  modified: number;
  changed: number;
  /** Written so shortly before that it could change again without its times moving. */
  fresh: boolean;
}

/** A file as it was when somebody looked at it. */
export type SeenFile = IndexedFile & FileStat;

export interface SourceScan {
  /** Every file of the project, whether or not it is an input. */
  listed: ReadonlySet<string>;
  /** Every input as it is now. */
  files: Map<string, SeenFile>;
  /** Inputs that are new or whose text differs from what the index was built from. */
  edited: string[];
  /** Inputs the index was built from that are gone. */
  removed: string[];
  /** Inputs whose times differ although their text does not. */
  touched: string[];
}

type Comparison = Omit<SourceScan, 'listed'>;

/** Files examined before giving other work a turn, such as taking in the listing. */
const TURN_FILES = 500;
const TIMESTAMP_GRAIN_MS = 50;

/**
 * Compare the project's files with the ones an index was built from. Reads only
 * files whose size or times moved, so an unchanged project costs one listing
 * and one `stat` per file.
 *
 * `isInput` picks files by name. Files already recorded are compared whether or
 * not it picks them, which covers inputs git ignores. `seen` tells what
 * `statFiles` found earlier.
 */
export async function scanSources(
  root: string,
  recorded: ReadonlyMap<string, IndexedFile>,
  isInput: (path: string) => boolean,
  listing: Iterable<string> | Promise<Iterable<string>> = listProjectFiles(root),
  seen?: ReadonlyMap<string, FileStat | null>,
): Promise<SourceScan> {
  // Most files are known already, so they can be examined while git lists the project.
  const scan = nothingFound();
  await inTurns(recorded, ([path, before]) => examine(root, path, before, scan));
  const listed = new Set(await listing);
  await inTurns(listed, (path) => {
    if (!recorded.has(path) && isInput(path)) examine(root, path, undefined, scan, seen?.get(path));
  });
  return { listed, ...scan };
}

/** What there is of these files, to be asked before others read them while a scan does. */
export const statFiles = (root: string, paths: readonly string[]): Map<string, FileStat | null> =>
  new Map(paths.map((path) => [path, stat(join(root, path))]));

/** Files as they are now, leaving out those that cannot be read. */
export function readFileStates(root: string, paths: Iterable<string>): SeenFile[] {
  const found = nothingFound();
  for (const path of paths) examine(root, path, undefined, found);
  return [...found.files.values()];
}

/** Whether nobody wrote the file since it was seen, not even to put back the same text. */
export function isAsSeen(root: string, file: SeenFile): boolean {
  const now = stat(join(root, file.path));
  return now !== null && sameStat(file, now);
}

const nothingFound = (): Comparison => ({ files: new Map(), edited: [], removed: [], touched: [] });

async function inTurns<One>(all: Iterable<One>, handle: (one: One) => void): Promise<void> {
  let handled = 0;
  for (const one of all) {
    handle(one);
    if (++handled % TURN_FILES === 0) await nextTurn();
  }
}

function examine(
  root: string,
  path: string,
  before: IndexedFile | undefined,
  scan: Comparison,
  now = stat(join(root, path)),
): void {
  if (now && before?.hash && sameStat(before, now)) {
    scan.files.set(path, { ...before, fresh: false });
    return;
  }
  const hash = now && contentHash(join(root, path));
  if (!hash) {
    if (before) scan.removed.push(path);
    return;
  }
  scan.files.set(path, { path, hash, ...now });
  if (before?.hash !== hash) scan.edited.push(path);
  else scan.touched.push(path);
}

/** Source that is a link counts where it really is, as for the compiler, and not at all outside of the project. */
function stat(file: string): FileStat | null {
  const place = lstatSync(file, { throwIfNoEntry: false });
  const isLink = place?.isSymbolicLink() === true;
  if (isLink && isSourcePath(file)) return null;
  const found = isLink ? statSync(file, { throwIfNoEntry: false }) : place;
  if (!found?.isFile()) return null;
  const { size, mtimeMs: modified, ctimeMs: changed } = found;
  return { size, modified, changed, fresh: Date.now() - Math.max(modified, changed) < TIMESTAMP_GRAIN_MS };
}

const sameStat = (left: IndexedFile, right: IndexedFile | FileStat): boolean =>
  left.size === right.size && left.modified === right.modified && left.changed === right.changed;

function contentHash(file: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}
