/**
 * What the project declares and which lines each declaration covers, read
 * straight from the index. Parameters, keys of object literals and members of
 * inline types belong to a declaration and are none themselves.
 */
import type { ScipDatabase } from '../storage/db.js';
import type { IndexedDefinition, SymbolMatch } from '../domain/types.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { SQLITE_PARAM_BATCH_SIZE } from '../storage/scip-mentions.js';
import { declaredSignature } from '../storage/scip-rows.js';
import { isFunctionLikeSymbol, leafName, leafSuffix, nameInFile, parentTypeName } from './symbol-parser.js';

interface FileSymbolResult {
  startLine: number;
  endLine: number;
  symbol: string;
  shortName: string;
  signature: string | null;
  relativePath: string;
  enclosingSymbol: string | null;
}

interface DefinitionRow extends Required<SymbolMatch> {
  kind: number | null;
  documentation: string | null;
  enclosingSymbol: string | null;
  exported: number | null;
}

const FILE_DEFINITIONS = createPerDbCache<string, IndexedDefinition[]>();

/** What a file declares, in source order. */
export function getDefinitionsForFile(db: ScipDatabase, relativePath: string): IndexedDefinition[] {
  return FILE_DEFINITIONS.get(db, relativePath, () => definitionsWhere(db, 'd.relative_path = ?', relativePath));
}

/** Declarations that meet a condition on `global_symbols gs`, `documents d` and `defn_enclosing_ranges der`. */
export function definitionsWhere(
  db: ScipDatabase,
  condition: string,
  ...parameters: readonly unknown[]
): IndexedDefinition[] {
  return db
    .all<DefinitionRow>(
      `SELECT gs.id AS symbolId, gs.symbol, der.document_id AS documentId, d.relative_path AS relativePath,
              der.start_line AS startLine, der.start_char AS startChar, der.end_line AS endLine, der.end_char AS endChar,
              gs.kind, gs.documentation, gs.enclosing_symbol AS enclosingSymbol, der.exported
         FROM defn_enclosing_ranges der
         JOIN documents d ON d.id = der.document_id
         JOIN global_symbols gs ON gs.id = der.symbol_id
        WHERE (${condition}) ${db.symbolNoiseFor('gs')}
        ORDER BY d.relative_path, der.start_line, der.start_char, der.end_line DESC, gs.symbol`,
      ...parameters,
    )
    .map((row) => ({
      ...row,
      exported: row.exported === null ? null : row.exported > 0,
      leaf: leafName(row.symbol),
      parentTypeName: parentTypeName(row.symbol),
      isFunctionLike: isFunctionLikeSymbol(row.symbol),
      isTypeLike: leafSuffix(row.symbol) === 'type',
    }));
}

/** Every declaration of each symbol. */
export function getDefinitionsForSymbols(db: ScipDatabase, symbols: readonly string[]): IndexedDefinition[] {
  const wanted = [...new Set(symbols)];
  const found: IndexedDefinition[] = [];
  for (let start = 0; start < wanted.length; start += SQLITE_PARAM_BATCH_SIZE) {
    const batch = wanted.slice(start, start + SQLITE_PARAM_BATCH_SIZE);
    found.push(...definitionsWhere(db, `gs.symbol IN (${batch.map(() => '?').join(',')})`, ...batch));
  }
  return found;
}

export function loadFileSymbols(db: ScipDatabase, path: string): FileSymbolResult[] {
  return getDefinitionsForFile(db, path).map((definition) => ({
    startLine: definition.startLine,
    endLine: definition.endLine,
    symbol: definition.symbol,
    shortName: nameInFile(definition.symbol),
    signature: declaredSignature(definition.documentation),
    relativePath: definition.relativePath,
    enclosingSymbol: definition.enclosingSymbol,
  }));
}
