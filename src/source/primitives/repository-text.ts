import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { TextDecoder } from 'node:util';
import type { ScipDatabase } from '../../storage/db.js';
import { createPerDbValue } from '../../storage/per-db-cache.js';
import {
  InputTooLargeError,
  isMissingProjectFileError,
  normalizeSafeProjectRelativePath,
  readProjectFile,
} from './project-file-boundary.js';

type SourceSemanticFreshnessState = 'aligned' | 'stale' | 'unavailable';

/**
 * Freshness of one source observation. Exact text is read from the current
 * worktree; semantic alignment compares those bytes with the indexed input
 * fingerprint when the file has compiler facts.
 */
export interface SourceObservationFreshness {
  exactText: {
    state: 'current';
    basis: 'working-tree-read';
    sha256: string;
  };
  semantic: {
    state: SourceSemanticFreshnessState;
    basis: 'indexed-input-fingerprint' | 'no-compiler-document' | 'fingerprint-unavailable';
  };
}

export interface RepositoryTextFile {
  relativePath: string;
  text: string;
  bytes: number;
  freshness: SourceObservationFreshness;
}

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

// These views belong to the reader's immutable compiler generation. Current
// source bytes still have to be read and hashed on every freshness check.
const INDEXED_DOCUMENTS = createPerDbValue<ReadonlySet<string>>();
const INDEXED_FINGERPRINTS = createPerDbValue<ReadonlyMap<string, string>>();

/** Read one exact, safe in-project UTF-8 text file without compiler lookup. */
// scip-query: ignore-wrapper — this boundary combines safe path resolution, bounded bytes, UTF-8 validation, and freshness.
export function readRepositoryTextFile(db: ScipDatabase, candidatePath: string): RepositoryTextFile | null {
  const relativePath = normalizeSafeProjectRelativePath(candidatePath);
  let bytes: Buffer;
  try {
    bytes = readProjectFile(db.config.projectRoot, relativePath, { inputKind: 'repository text file' });
  } catch (error) {
    if (isMissingProjectFileError(error) || error instanceof InputTooLargeError) return null;
    throw error;
  }
  const text = decodeText(bytes);
  if (text === null) return null;
  return repositoryTextFile(relativePath, bytes, text, indexedSourceFingerprints(db), indexedDocumentSet(db));
}

function repositoryTextFile(
  relativePath: string,
  bytes: Buffer,
  text: string,
  fingerprints: ReadonlyMap<string, string>,
  indexedDocuments: ReadonlySet<string>,
  knownSha256?: string,
): RepositoryTextFile {
  const sha256 = knownSha256 ?? hashBytes(bytes);
  return {
    relativePath,
    text,
    bytes: bytes.byteLength,
    freshness: {
      exactText: { state: 'current', basis: 'working-tree-read', sha256 },
      semantic: semanticFreshness(relativePath, sha256, fingerprints, indexedDocuments),
    },
  };
}

function semanticFreshness(
  relativePath: string,
  sha256: string | undefined,
  fingerprints: ReadonlyMap<string, string>,
  indexedDocuments: ReadonlySet<string>,
): SourceObservationFreshness['semantic'] {
  if (!indexedDocuments.has(relativePath)) return { state: 'unavailable', basis: 'no-compiler-document' };
  const indexedHash = fingerprints.get(relativePath);
  if (!indexedHash || !sha256) return { state: 'unavailable', basis: 'fingerprint-unavailable' };
  return {
    state: indexedHash === sha256 ? 'aligned' : 'stale',
    basis: 'indexed-input-fingerprint',
  };
}

function indexedDocumentSet(db: ScipDatabase): ReadonlySet<string> {
  return INDEXED_DOCUMENTS.get(
    db,
    () =>
      new Set(
        db
          .all<{
            relative_path: string;
          }>(`SELECT documents.relative_path FROM documents WHERE 1 = 1`)
          .map((row) => row.relative_path),
      ),
  );
}

/** Source hashes attached to this reader's compiler generation, used to establish semantic freshness. */
function indexedSourceFingerprints(db: ScipDatabase): ReadonlyMap<string, string> {
  return INDEXED_FINGERPRINTS.get(db, () => {
    if (!db.generation.record) return new Map();
    const files = db.all<{ path: string; hash: string }>('SELECT path, hash FROM project_files WHERE hash IS NOT NULL');
    return new Map(files.map(({ path, hash }) => [path, hash]));
  });
}

function decodeText(bytes: Buffer): string | null {
  return isTextBytes(bytes) ? UTF8_DECODER.decode(bytes) : null;
}

function isTextBytes(bytes: Buffer): boolean {
  return !bytes.includes(0) && isUtf8(bytes);
}

function hashBytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
