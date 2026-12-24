import { batches } from './db.js';
import type { ScipDatabase } from './db.js';
import { createPerDbCache, createPerDbValue } from './per-db-cache.js';
import { decodeOccurrences, type OccurrenceSpan, type StoredOccurrence } from './occurrence-blobs.js';

/** One compiler-bound token. Columns count UTF-16 units. */
export interface ScipOccurrence extends OccurrenceSpan {
  symbol: string;
}

export interface OccurrenceChunk {
  chunkId: number;
  documentId: number;
  relativePath: string;
}

const DEFINITION_ROLE = 1;
/** Every use of the symbol in the chunk is an import or export, or inside its own declaration. */
const IMPORT_ROLE = 2;

const DECODED_CHUNKS = createPerDbCache<number, readonly ScipOccurrence[] | null>(4096);

/** Chunks whose occurrences mention any requested symbol outside its definition. */
export function referenceChunks(db: ScipDatabase, symbolIds: readonly number[]): OccurrenceChunk[] {
  const chunks = new Map<number, OccurrenceChunk>();
  for (const ids of batches(symbolIds)) {
    const rows = db.all<OccurrenceChunk>(
      `SELECT DISTINCT c.id AS chunkId, c.document_id AS documentId,
              d.relative_path AS relativePath
         FROM mentions m
         JOIN chunks c ON c.id = m.chunk_id
         JOIN documents d ON d.id = c.document_id
        WHERE m.symbol_id IN (${ids.map(() => '?').join(',')}) AND m.role != ${DEFINITION_ROLE}`,
      ...ids,
    );
    for (const row of rows) chunks.set(row.chunkId, row);
  }
  return [...chunks.values()];
}

interface ReferencingDocument {
  indexedId: number;
  file: string;
  /** The file only imports or re-exports the symbol. */
  importOnly: 0 | 1;
}

/** Files that mention any requested symbol outside its definition. */
export function referencingDocuments(db: ScipDatabase, symbolIds: readonly number[]): ReferencingDocument[] {
  const rows: ReferencingDocument[] = [];
  for (const ids of batches(symbolIds)) {
    for (const row of db.all<ReferencingDocument>(
      `SELECT m.symbol_id AS indexedId, d.relative_path AS file, MIN(m.role = ${IMPORT_ROLE}) AS importOnly
         FROM mentions m
         JOIN chunks c ON c.id = m.chunk_id
         JOIN documents d ON d.id = c.document_id
        WHERE m.symbol_id IN (${ids.map(() => '?').join(',')}) AND m.role != ${DEFINITION_ROLE}
        GROUP BY m.symbol_id, c.document_id`,
      ...ids,
    ))
      rows.push(row);
  }
  return rows;
}

/** Every chunk of one document that overlaps the given lines. */
export function documentChunks(
  db: ScipDatabase,
  documentId: number,
  startLine = 0,
  endLine = Number.MAX_SAFE_INTEGER,
): OccurrenceChunk[] {
  return db.all<OccurrenceChunk>(
    `SELECT c.id AS chunkId, c.document_id AS documentId,
            d.relative_path AS relativePath
       FROM chunks c JOIN documents d ON d.id = c.document_id
      WHERE c.document_id = ? AND c.start_line <= ? AND c.end_line >= ?
      ORDER BY c.chunk_index`,
    documentId,
    endLine,
    startLine,
  );
}

/** Every occurrence in one file, in source order, or null when the index has none to read for it. */
export function fileOccurrences(db: ScipDatabase, relativePath: string): ScipOccurrence[] | null {
  const chunks = db.all<{ id: number }>(
    `SELECT c.id FROM chunks c JOIN documents d ON d.id = c.document_id
      WHERE d.relative_path = ? ORDER BY c.chunk_index`,
    relativePath,
  );
  if (chunks.length === 0) return null;
  const decoded = chunkOccurrences(
    db,
    chunks.map(({ id }) => id),
  );
  const occurrences: ScipOccurrence[] = [];
  for (const { id } of chunks) {
    const chunk = decoded.get(id);
    if (!chunk) return null;
    occurrences.push(...chunk);
  }
  return occurrences;
}

/** Uses of project-wide symbols by id in the parts of a document that overlap some lines, and what is around those. */
export function occurrencesNear(
  db: ScipDatabase,
  documentId: number,
  ranges: readonly { startLine: number; endLine: number }[],
): (OccurrenceSpan & { symbol: number })[] {
  const chunks = db.all<{ id: number; start: number; end: number }>(
    'SELECT id, start_line AS start, end_line AS end FROM chunks WHERE document_id = ? ORDER BY chunk_index',
    documentId,
  );
  const near = chunks.filter(({ start, end }) =>
    ranges.some(({ startLine, endLine }) => startLine <= end && endLine >= start),
  );
  const isGlobal = (symbol: number | string): boolean => typeof symbol === 'number';
  const blobs = chunkBlobs(
    db,
    near.map(({ id }) => id),
  );
  return [...blobs].flatMap(({ blob }) => decodeOccurrences(blob, isGlobal) ?? []) as (OccurrenceSpan & {
    symbol: number;
  })[];
}

/**
 * Decoded occurrences per chunk. A chunk maps to null when the index holds no
 * readable occurrences for it, so a caller can tell "none" from "unknown".
 */
export function chunkOccurrences(
  db: ScipDatabase,
  chunkIds: readonly number[],
): Map<number, readonly ScipOccurrence[] | null> {
  const result = new Map<number, readonly ScipOccurrence[] | null>();
  const missing: number[] = [];
  for (const id of chunkIds) {
    if (DECODED_CHUNKS.has(db, id))
      result.set(
        id,
        DECODED_CHUNKS.get(db, id, () => null),
      );
    else missing.push(id);
  }
  const decoded = new Map<number, StoredOccurrence[] | null>();
  for (const { id, blob } of chunkBlobs(db, missing)) decoded.set(id, decodeOccurrences(blob));
  const names = symbolNames(db, decoded.values());
  for (const [id, stored] of decoded) {
    result.set(
      id,
      DECODED_CHUNKS.get(db, id, () => stored && named(stored, names)),
    );
  }
  return result;
}

/** The same, but only for the given symbols, by id. Much cheaper when chunks hold many others. */
export function symbolOccurrences(
  db: ScipDatabase,
  chunkIds: readonly number[],
  symbols: ReadonlyMap<number, string>,
): Map<number, readonly ScipOccurrence[] | null> {
  const wanted = (symbol: number | string) => typeof symbol === 'number' && symbols.has(symbol);
  const result = new Map<number, readonly ScipOccurrence[] | null>();
  for (const { id, blob } of chunkBlobs(db, chunkIds)) {
    const stored = decodeOccurrences(blob, wanted);
    result.set(id, stored && named(stored, symbols));
  }
  return result;
}

function* chunkBlobs(db: ScipDatabase, ids: readonly number[]): Generator<{ id: number; blob: Uint8Array | null }> {
  for (const batch of batches(ids)) {
    yield* db.all<{ id: number; blob: Uint8Array | null }>(
      `SELECT id, occurrences AS blob FROM chunks WHERE id IN (${batch.map(() => '?').join(',')})`,
      ...batch,
    );
  }
}

/** Puts names in place of ids. The objects are fresh, so they are changed rather than copied. */
function named(stored: StoredOccurrence[], names: ReadonlyMap<number, string>): ScipOccurrence[] {
  for (const occurrence of stored)
    if (typeof occurrence.symbol === 'number') occurrence.symbol = names.get(occurrence.symbol) ?? '';
  return stored as ScipOccurrence[];
}

const SYMBOL_NAMES = createPerDbValue<Map<number, string>>();

function symbolNames(db: ScipDatabase, chunks: Iterable<StoredOccurrence[] | null>): ReadonlyMap<number, string> {
  const names = SYMBOL_NAMES.get(db, () => new Map());
  const missing = new Set<number>();
  for (const chunk of chunks)
    for (const { symbol } of chunk ?? []) if (typeof symbol === 'number' && !names.has(symbol)) missing.add(symbol);
  const ids = [...missing];
  for (const batch of batches(ids)) {
    for (const { id, symbol } of db.all<{ id: number; symbol: string }>(
      `SELECT id, symbol FROM global_symbols WHERE id IN (${batch.map(() => '?').join(',')})`,
      ...batch,
    ))
      names.set(id, symbol);
  }
  return names;
}
