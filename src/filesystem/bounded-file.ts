import { closeSync, fstatSync, openSync, readSync, type PathLike, type Stats } from 'node:fs';

// Per-file records in reindex metadata pass 8 MiB at 17,000 source files.
export const SMALL_ARTIFACT_MAX_BYTES = 64 * 1024 * 1024;
export const SOURCE_ARTIFACT_MAX_BYTES = 64 * 1024 * 1024;
// Artifacts are framed one document at a time, so this bounds a single positional read, not the heap.
// 17,000 TypeScript files already produce more than 512 MiB.
export const SCIP_ARTIFACT_MAX_BYTES = 2 ** 31 - 1;

export class BoundedFileReadError extends Error {
  readonly code = 'SCIP_QUERY_BOUNDED_FILE_READ';

  constructor(
    readonly inputKind: string,
    readonly inputPath: string,
    readonly reason: 'not-regular' | 'too-large' | 'changed-during-read',
    readonly observedBytes: number,
    readonly limitBytes: number,
  ) {
    const detail =
      reason === 'too-large'
        ? `is ${observedBytes} bytes; the safety limit is ${limitBytes} bytes`
        : reason === 'not-regular'
          ? 'is not a regular file'
          : 'changed while it was being read';
    super(`${inputKind} ${JSON.stringify(inputPath)} ${detail}`);
    this.name = 'BoundedFileReadError';
  }
}

interface BoundedFileReadOptions {
  maxBytes: number;
  inputKind: string;
}

/**
 * Materialize one regular file only after checking its size through the same
 * open descriptor used for the read. Allocate and read only the admitted size;
 * reject observed metadata changes or truncation afterward. This is not an
 * atomic snapshot of a concurrently writable file.
 */
export function readFileWithinLimit(path: PathLike, options: BoundedFileReadOptions): Buffer {
  assertNonNegativeByteLimit(options.maxBytes);
  const displayPath = String(path);
  const descriptor = openSync(path, 'r');
  try {
    const before = fstatSync(descriptor);
    assertReadableIdentity(before, options, displayPath);
    const content = readFileDescriptorBytes(descriptor, before.size);
    assertReadUnchanged(before, fstatSync(descriptor), content.byteLength, options, displayPath);
    return content;
  } finally {
    closeSync(descriptor);
  }
}

/** Read at most an admitted regular-file size from offset zero; the caller retains descriptor ownership. */
export function readFileDescriptorBytes(descriptor: number, byteLength: number): Buffer {
  assertNonNegativeByteLimit(byteLength);
  const content = Buffer.allocUnsafe(byteLength);
  let offset = 0;
  while (offset < content.length) {
    const count = readSync(descriptor, content, offset, content.length - offset, offset);
    if (count === 0) break;
    offset += count;
  }
  return content.subarray(0, offset);
}

export function readTextFileWithinLimit(
  path: PathLike,
  options: BoundedFileReadOptions,
  encoding: BufferEncoding = 'utf8',
): string {
  return readFileWithinLimit(path, options).toString(encoding);
}

export function readSmallArtifactText(path: PathLike, inputKind: string): string {
  return readTextFileWithinLimit(path, { maxBytes: SMALL_ARTIFACT_MAX_BYTES, inputKind });
}

/**
 * Read a stream or already-open descriptor without ever retaining more than
 * the declared byte budget. Ownership of the descriptor stays with the caller.
 */
function readFileDescriptorWithinLimit(descriptor: number, options: BoundedFileReadOptions): Buffer {
  assertNonNegativeByteLimit(options.maxBytes);
  const chunks: Buffer[] = [];
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let totalBytes = 0;
  for (;;) {
    const bytesRead = readSync(descriptor, buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    totalBytes += bytesRead;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > options.maxBytes) {
      throw new BoundedFileReadError(
        options.inputKind,
        `file descriptor ${descriptor}`,
        'too-large',
        totalBytes,
        options.maxBytes,
      );
    }
    chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, totalBytes);
}

export function readTextFileDescriptorWithinLimit(
  descriptor: number,
  options: BoundedFileReadOptions,
  encoding: BufferEncoding = 'utf8',
): string {
  return readFileDescriptorWithinLimit(descriptor, options).toString(encoding);
}

/**
 * Read a bounded pseudo-file such as Linux procfs. Pseudo-files commonly
 * report a metadata size of zero, so regular-file preallocation checks cannot
 * describe their real stream length.
 */
function readStreamPathWithinLimit(path: PathLike, options: BoundedFileReadOptions): Buffer {
  const descriptor = openSync(path, 'r');
  try {
    return readFileDescriptorWithinLimit(descriptor, options);
  } finally {
    closeSync(descriptor);
  }
}

// scip-query: ignore-wrapper — the text boundary owns bounded stream decoding and its default encoding.
export function readTextStreamPathWithinLimit(
  path: PathLike,
  options: BoundedFileReadOptions,
  encoding: BufferEncoding = 'utf8',
): string {
  return readStreamPathWithinLimit(path, options).toString(encoding);
}

function assertReadUnchanged(
  before: Stats,
  after: Stats,
  bytesRead: number,
  options: BoundedFileReadOptions,
  displayPath: string,
): void {
  // Atomic replacement can change the old inode's ctime/link count without
  // changing the complete bytes still held by this descriptor.
  if (
    after.dev !== before.dev ||
    after.ino !== before.ino ||
    after.size !== before.size ||
    after.mtimeMs !== before.mtimeMs ||
    bytesRead !== before.size
  ) {
    throw new BoundedFileReadError(options.inputKind, displayPath, 'changed-during-read', after.size, options.maxBytes);
  }
}

function assertReadableIdentity(
  stat: ReturnType<typeof fstatSync>,
  options: BoundedFileReadOptions,
  displayPath: string,
): void {
  if (!stat.isFile()) {
    throw new BoundedFileReadError(options.inputKind, displayPath, 'not-regular', Number(stat.size), options.maxBytes);
  }
  if (stat.size > options.maxBytes) {
    throw new BoundedFileReadError(options.inputKind, displayPath, 'too-large', Number(stat.size), options.maxBytes);
  }
}

// scip-query: ignore-wrapper — every bounded reader shares this one byte-limit safety invariant and error contract.
export function assertNonNegativeByteLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError(`maxBytes must be a non-negative safe integer; received ${maxBytes}`);
  }
}
