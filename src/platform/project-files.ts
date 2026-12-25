import { closeSync, fstatSync, lstatSync, openSync, realpathSync, type Stats } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  isPathInsideProject,
  normalizeSafeProjectRelativePath,
  UnsafeProjectPathError,
} from '../domain/path-normalization.js';
import { assertNonNegativeByteLimit, readFileDescriptorBytes } from './bounded-file.js';
import { physicalFolder } from './project-listing.js';

const DEFAULT_PROJECT_SOURCE_LIMIT_BYTES = 64 * 1024 * 1024;

/**
 * A project-file proof identifies one existing regular file whose canonical
 * path is beneath the canonical project root. The canonical containment and
 * file identity make every later source read depend on a checked filesystem
 * referent rather than on repository-controlled path text alone.
 */
interface ResolvedProjectFile {
  readonly projectRoot: string;
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly device: number;
  readonly inode: number;
}

export class InputTooLargeError extends Error {
  readonly code = 'SCIP_QUERY_INPUT_TOO_LARGE';

  constructor(
    readonly inputKind: string,
    readonly inputPath: string,
    readonly observedBytes: number,
    readonly limitBytes: number,
  ) {
    super(
      `${inputKind} ${JSON.stringify(inputPath)} is ${observedBytes} bytes; ` +
        `the safety limit is ${limitBytes} bytes`,
    );
    this.name = 'InputTooLargeError';
  }
}

interface ProjectFileReadOptions {
  maxBytes?: number;
  inputKind?: string;
}

/** One call to the system instead of one per folder. On Windows it would spell out short names, which others keep. */
const physicalPath = process.platform === 'win32' ? realpathSync : realpathSync.native;

export function resolveProjectFile(
  projectRoot: string,
  candidatePath: string,
  opts: ProjectFileReadOptions = {},
): ResolvedProjectFile {
  const relativePath = normalizeSafeProjectRelativePath(candidatePath);
  const canonicalProjectRoot = physicalFolder(projectRoot, physicalPath);
  const checked = (path: string): string => {
    if (isPathInsideProject(canonicalProjectRoot, path) && path !== canonicalProjectRoot) return path;
    throw new UnsafeProjectPathError(candidatePath, 'outside-project');
  };
  const { path, stat } = physicalFile(checked(resolve(canonicalProjectRoot, ...relativePath.split('/'))));
  const absolutePath = checked(path);
  if (!stat.isFile()) throw new UnsafeProjectPathError(candidatePath, 'not-a-file');
  const maxBytes = opts.maxBytes ?? DEFAULT_PROJECT_SOURCE_LIMIT_BYTES;
  assertNonNegativeByteLimit(maxBytes);
  if (stat.size > maxBytes) {
    throw new InputTooLargeError(opts.inputKind ?? 'project file', relativePath, stat.size, maxBytes);
  }
  return {
    projectRoot: canonicalProjectRoot,
    relativePath,
    absolutePath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    device: stat.dev,
    inode: stat.ino,
  };
}

/** Where a file really is. Files of one folder share the way there, so only a link takes a look of its own. */
function physicalFile(path: string): { path: string; stat: Stats } {
  const place = join(physicalFolder(dirname(path), physicalPath), basename(path));
  const stat = lstatSync(place);
  if (!stat.isSymbolicLink()) return { path: place, stat };
  const target = physicalPath(place);
  return { path: target, stat: lstatSync(target) };
}

/** Times to read a file that somebody is writing at the same moment. */
const READ_ATTEMPTS = 20;

export function readProjectFile(projectRoot: string, candidatePath: string, opts: ProjectFileReadOptions = {}): Buffer {
  for (let attempt = 1; ; attempt += 1)
    try {
      return readUnlessChanged(projectRoot, candidatePath, opts);
    } catch (error) {
      const changed = error instanceof UnsafeProjectPathError && error.reason === 'changed-during-read';
      if (!changed || attempt === READ_ATTEMPTS) throw error;
    }
}

function readUnlessChanged(projectRoot: string, candidatePath: string, opts: ProjectFileReadOptions): Buffer {
  const resolvedFile = resolveProjectFile(projectRoot, candidatePath, opts);
  const maxBytes = opts.maxBytes ?? DEFAULT_PROJECT_SOURCE_LIMIT_BYTES;

  const descriptor = openSync(resolvedFile.absolutePath, 'r');
  try {
    const before = fstatSync(descriptor);
    assertResolvedProjectFileIdentity(before, resolvedFile, candidatePath);
    if (before.size > maxBytes) {
      throw new InputTooLargeError(opts.inputKind ?? 'project file', resolvedFile.relativePath, before.size, maxBytes);
    }

    const content = readFileDescriptorBytes(descriptor, before.size);
    const after = fstatSync(descriptor);
    assertResolvedProjectFileIdentity(after, resolvedFile, candidatePath);
    // A pathname replacement may unlink this descriptor's inode without changing its bytes.
    if (content.byteLength !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new UnsafeProjectPathError(candidatePath, 'changed-during-read');
    }
    return content;
  } finally {
    closeSync(descriptor);
  }
}

export function readProjectFileText(
  projectRoot: string,
  candidatePath: string,
  opts: ProjectFileReadOptions = {},
): string {
  return readProjectFile(projectRoot, candidatePath, opts).toString('utf8');
}

function assertResolvedProjectFileIdentity(
  stat: Stats,
  resolvedFile: ResolvedProjectFile,
  candidatePath: string,
): void {
  if (
    !stat.isFile() ||
    stat.dev !== resolvedFile.device ||
    stat.ino !== resolvedFile.inode ||
    stat.size !== resolvedFile.size
  ) {
    throw new UnsafeProjectPathError(candidatePath, 'changed-during-read');
  }
}

export function isMissingProjectFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

export function projectFileExists(projectRoot: string, candidatePath: string): boolean {
  try {
    resolveProjectFile(projectRoot, candidatePath);
    return true;
  } catch (error) {
    if (isMissingProjectFileError(error)) return false;
    throw error;
  }
}
