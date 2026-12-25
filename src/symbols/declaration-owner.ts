import type { ScipDatabase } from '../storage/db.js';
import type { SymbolMatch } from '../domain/types.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { chunkOccurrences, documentChunks, type ScipOccurrence } from '../storage/scip-occurrences.js';
import { getSourceText } from '../source/source-text.js';

type SourcePosition = Pick<ScipOccurrence, 'startLine' | 'startChar'>;

interface DeclarationRange extends SymbolMatch {
  startChar: number;
  endChar: number;
  /** Something runs to make it when its file loads, as for `createStore()`. */
  isMade: 0 | 1;
  /** Index of the nearest declaration around it, or -1. */
  parent: number;
}

/** Members of an inline `{ … }` type, which belong to whatever declares the type. */
const ANONYMOUS_TYPE_MEMBER = /typeLiteral\$\d+:[^/#]+$/;
/** The symbol of a file or module, which owns nothing in particular. */
const MODULE = /\/$|__init__:$/;

const DECLARATION_RANGES = createPerDbCache<number, readonly DeclarationRange[]>();

/** Declarations of one document in source order, each linked to the one around it. */
export function declarationRanges(db: ScipDatabase, documentId: number, file: string): readonly DeclarationRange[] {
  return DECLARATION_RANGES.get(db, documentId, () => {
    const rows = db.all<Omit<DeclarationRange, 'parent'>>(
      `SELECT der.symbol_id AS symbolId, gs.symbol, der.document_id AS documentId, ? AS relativePath,
              der.start_line AS startLine, der.start_char AS startChar,
              der.end_line AS endLine, der.end_char AS endChar, der.runs = 2 AS isMade
         FROM defn_enclosing_ranges der JOIN global_symbols gs ON gs.id = der.symbol_id
        WHERE der.document_id = ?
        ORDER BY der.start_line, der.start_char, der.end_line DESC, der.end_char DESC`,
      file,
      documentId,
    );
    const ranges: DeclarationRange[] = [];
    for (const row of rows) {
      if (MODULE.test(row.symbol) || ANONYMOUS_TYPE_MEMBER.test(row.symbol)) continue;
      let parent = ranges.length - 1;
      while (parent >= 0 && !contains(ranges[parent]!, row.startLine, row.startChar)) parent = ranges[parent]!.parent;
      ranges.push({ ...row, parent });
    }
    return ranges;
  });
}

/** Finds the innermost declaration around a position of one document, or null directly in a module. */
export function ownersIn(
  db: ScipDatabase,
  documentId: number,
  file: string,
): (position: SourcePosition) => SymbolMatch | null {
  const ranges = declarationRanges(db, documentId, file);
  return (position) => innermostAround(ranges, position);
}

function innermostAround(ranges: readonly DeclarationRange[], position: SourcePosition): SymbolMatch | null {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (startsAfter(ranges[middle]!, position)) high = middle;
    else low = middle + 1;
  }
  let index = low - 1;
  while (index >= 0 && !contains(ranges[index]!, position.startLine, position.startChar)) index = ranges[index]!.parent;
  return ranges[index] ?? null;
}

function startsAfter(range: DeclarationRange, position: SourcePosition): boolean {
  return (
    range.startLine > position.startLine ||
    (range.startLine === position.startLine && range.startChar > position.startChar)
  );
}

type Range = Pick<DeclarationRange, 'startLine' | 'startChar' | 'endLine' | 'endChar'>;

export function contains(range: Range, line: number, character: number): boolean {
  if (line < range.startLine || (line === range.startLine && character < range.startChar)) return false;
  return line < range.endLine || (line === range.endLine && character < range.endChar);
}

/**
 * The declaration a `file:line` selector points at: the first one named on the
 * line, else the innermost one whose body contains the lines. Parameters are
 * skipped in favor of their function, because every one-line signature would
 * otherwise select its own argument.
 */
export function declarationAtLines(
  db: ScipDatabase,
  documentId: number,
  file: string,
  startLine: number,
  endLine: number,
): SymbolMatch | null {
  if (startLine === endLine) {
    const named = namedOnLine(db, documentId, file, startLine);
    if (named) return named;
  }
  const text = getSourceText(db, file).split('\n')[startLine] ?? '';
  const ranges = declarationRanges(db, documentId, file);
  let owner = innermostAround(ranges, { startLine, startChar: Math.max(0, text.search(/\S/)) });
  while (owner && (owner.endLine < endLine || INSIDE_SIGNATURE.test(owner.symbol))) {
    const { parent } = ranges.find((range) => range.symbolId === owner!.symbolId)!;
    owner = ranges[parent] ?? null;
  }
  return owner;
}

/** Parameters, type parameters and the members of inline parameter types. */
export const INSIDE_SIGNATURE = /\(\+?\d*\)\.[([]|\)$|\]$/;

function namedOnLine(db: ScipDatabase, documentId: number, file: string, line: number): SymbolMatch | null {
  let first: ScipOccurrence | null = null;
  const chunks = documentChunks(db, documentId, line, line);
  const decoded = chunkOccurrences(
    db,
    chunks.map((chunk) => chunk.chunkId),
  );
  for (const chunk of chunks) {
    for (const occurrence of decoded.get(chunk.chunkId) ?? []) {
      if (!occurrence.definition || occurrence.startLine !== line) continue;
      const { symbol, startChar } = occurrence;
      if (symbol.startsWith('local ') || MODULE.test(symbol) || INSIDE_SIGNATURE.test(symbol)) continue;
      if (!first || startChar < first.startChar) first = occurrence;
    }
  }
  const symbolId = first && db.symbolIds([first.symbol]).get(first.symbol);
  if (!first || !symbolId) return null;
  return (
    declarationRanges(db, documentId, file).find((range) => range.symbolId === symbolId) ?? {
      symbolId,
      symbol: first.symbol,
      documentId,
      relativePath: file,
      startLine: line,
      endLine: line,
    }
  );
}
