import type { ScipDatabase } from '../../storage/db.js';
import type { SymbolMatch } from '../../domain/types.js';
import { createPerDbCache } from '../../storage/per-db-cache.js';
import {
  chunkOccurrences,
  documentChunks,
  referenceChunks,
  referencingDocuments,
  symbolOccurrences,
  type OccurrenceChunk,
  type ScipOccurrence,
} from '../../storage/scip-occurrences.js';
import { SQLITE_PARAM_BATCH_SIZE } from '../../storage/scip-mentions.js';
import type { UseForm } from '../../storage/occurrence-blobs.js';
import { owningDeclaration } from '../declaration-owner.js';

/** One use of a symbol. */
export interface SymbolReference {
  file: string;
  line: number;
  form: UseForm;
  /** Innermost indexed declaration around the use; null when it sits at module level. */
  owner: SymbolMatch | null;
}

export type NamedSymbol = Pick<SymbolMatch, 'symbol' | 'symbolId'>;

interface LocatedOccurrence {
  chunk: OccurrenceChunk;
  occurrence: ScipOccurrence;
}

/** Other files that name each symbol, imports included. Symbols nobody else names are left out. */
export function referencingFiles(
  db: ScipDatabase,
  symbols: readonly SymbolMatch[],
  skip: (file: string) => boolean = () => false,
): Map<number, Set<string>> {
  return outsideFiles(db, symbols, ({ file }) => !skip(file));
}

interface OutsideUse {
  file: string;
  importOnly: boolean;
}

function outsideFiles(
  db: ScipDatabase,
  symbols: readonly SymbolMatch[],
  counts: (use: OutsideUse) => boolean,
): Map<number, Set<string>> {
  const result = new Map<number, Set<string>>();
  const ownFile = new Map(symbols.map(({ symbolId, relativePath }) => [symbolId, relativePath]));
  const add = (symbolId: number, use: OutsideUse): void => {
    if (use.file === ownFile.get(symbolId) || !counts(use)) return;
    const files = result.get(symbolId);
    if (files) files.add(use.file);
    else result.set(symbolId, new Set([use.file]));
  };
  const indexed = indexedNames(db, symbols);
  for (const { indexedId, file, importOnly } of referencingDocuments(db, [...indexed.keys()]))
    for (const symbolId of indexed.get(indexedId)!.symbolIds) add(symbolId, { file, importOnly: importOnly === 1 });
  return result;
}

/** Every use of each symbol, keyed by symbol id. Reads just the index chunks that mention a requested symbol. */
export function symbolReferences(db: ScipDatabase, symbols: readonly NamedSymbol[]): Map<number, SymbolReference[]> {
  const result = new Map<number, SymbolReference[]>();
  for (const [symbolId, occurrences] of locateOccurrences(db, symbols)) {
    result.set(
      symbolId,
      occurrences.map(({ chunk, occurrence }) => ({
        file: chunk.relativePath,
        line: occurrence.startLine,
        form: occurrence.form ?? 'reference',
        owner: owningDeclaration(db, chunk.documentId, chunk.relativePath, occurrence),
      })),
    );
  }
  return result;
}

/** Where a symbol is used. */
export interface SymbolPlace {
  file: string;
  line: number;
  char: number;
  form: UseForm;
}

/** Every use of each symbol with its position, without looking up what surrounds it. */
export function symbolPlaces(db: ScipDatabase, symbols: readonly NamedSymbol[]): Map<number, SymbolPlace[]> {
  return new Map(
    [...locateOccurrences(db, symbols)].map(([symbolId, occurrences]) => [
      symbolId,
      occurrences.map(({ chunk, occurrence: { startLine, startChar, form = 'reference' } }) => ({
        file: chunk.relativePath,
        line: startLine,
        char: startChar,
        form,
      })),
    ]),
  );
}

function locateOccurrences(db: ScipDatabase, symbols: readonly NamedSymbol[]): Map<number, LocatedOccurrence[]> {
  const requested = new Map<string, readonly number[]>();
  const names = new Map<number, string>();
  for (const [indexedId, { name, symbolIds }] of indexedNames(db, symbols)) {
    requested.set(name, symbolIds);
    names.set(indexedId, name);
  }
  const chunks = referenceChunks(db, [...names.keys()]);
  const decoded = symbolOccurrences(
    db,
    chunks.map((chunk) => chunk.chunkId),
    names,
  );
  const result = new Map<number, LocatedOccurrence[]>(symbols.map((symbol) => [symbol.symbolId, []]));
  for (const chunk of chunks) {
    for (const occurrence of decoded.get(chunk.chunkId) ?? []) {
      if (occurrence.definition) continue;
      for (const symbolId of requested.get(occurrence.symbol) ?? []) result.get(symbolId)!.push({ chunk, occurrence });
    }
  }
  return result;
}

/** The names the index uses for each symbol, by id, with the symbols each stands for. */
function indexedNames(
  db: ScipDatabase,
  symbols: readonly NamedSymbol[],
): Map<number, { name: string; symbolIds: number[] }> {
  const result = new Map<number, { name: string; symbolIds: number[] }>();
  const add = (indexedId: number, name: string, symbolId: number): void => {
    const known = result.get(indexedId);
    if (known) known.symbolIds.push(symbolId);
    else result.set(indexedId, { name, symbolIds: [symbolId] });
  };
  const companions = new Map<string, number[]>();
  for (const { symbol, symbolId } of symbols) {
    add(symbolId, symbol, symbolId);
    const companion = companionSymbol(symbol);
    if (companion) companions.set(companion, [...(companions.get(companion) ?? []), symbolId]);
  }
  const names = [...companions.keys()];
  for (let offset = 0; offset < names.length; offset += SQLITE_PARAM_BATCH_SIZE) {
    const batch = names.slice(offset, offset + SQLITE_PARAM_BATCH_SIZE);
    for (const { id, symbol } of db.all<{ id: number; symbol: string }>(
      `SELECT id, symbol FROM global_symbols WHERE symbol IN (${batch.map(() => '?').join(',')})`,
      ...batch,
    ))
      for (const symbolId of companions.get(symbol)!) add(id, symbol, symbolId);
  }
  return result;
}

/**
 * The other name the compiler uses for the same source-level symbol.
 * `new Store()` binds to the constructor rather than the class, and a property
 * with accessors has separate symbols for reads and writes.
 */
function companionSymbol(symbol: string): string | null {
  if (symbol.endsWith('#')) return `${symbol}\`<constructor>\`().`;
  const accessor = /`<(get|set)>([^`]+)`\(\)\.$/.exec(symbol);
  if (!accessor) return null;
  return `${symbol.slice(0, accessor.index)}\`<${accessor[1] === 'get' ? 'set' : 'get'}>${accessor[2]}\`().`;
}

/** One use, seen from the file it appears in. */
interface DocumentUse {
  symbol: string;
  line: number;
  form: UseForm;
  owner: SymbolMatch | null;
}

/** Uses of project-wide symbols in one document. */
export function documentUses(db: ScipDatabase, documentId: number): readonly DocumentUse[] {
  return DOCUMENT_USES.get(db, documentId, () => {
    const chunks = documentChunks(db, documentId);
    const decoded = chunkOccurrences(
      db,
      chunks.map((chunk) => chunk.chunkId),
    );
    const uses: DocumentUse[] = [];
    for (const chunk of chunks) {
      for (const occurrence of decoded.get(chunk.chunkId) ?? []) {
        if (occurrence.definition || occurrence.symbol.startsWith('local ')) continue;
        uses.push({
          symbol: occurrence.symbol,
          line: occurrence.startLine,
          form: occurrence.form ?? 'reference',
          owner: owningDeclaration(db, chunk.documentId, chunk.relativePath, occurrence),
        });
      }
    }
    return uses;
  });
}

const DOCUMENT_USES = createPerDbCache<number, readonly DocumentUse[]>(1024);
