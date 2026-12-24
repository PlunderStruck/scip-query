import type { ScipDatabase } from '../../storage/db.js';
import { looseUses } from '../../storage/loose-names.js';
import { findFirstSymbolMatch, librarySymbols } from '../../symbols/symbol-lookup.js';
import { symbolReferences, type NamedSymbol, type SymbolReference } from '../../symbols/symbol-references.js';
import { isCallableSymbol, isFunctionLikeSymbol, lookupName, nameInFile } from '../../symbols/symbol-parser.js';

export interface RefResult {
  relativePath: string;
  line: number;
  evidence?: 'indexed-occurrence' | 'indexed-definition';
  /** How the line uses the symbol. */
  use?: SymbolReference['form'];
  /** Declaration around the use; absent at module level. */
  enclosing?: string;
}

/** Most informative use wins when one line holds several. */
const USE_PRIORITY: Readonly<Record<SymbolReference['form'], number>> = {
  call: 0,
  construct: 0,
  render: 0,
  reference: 1,
  qualifier: 1,
  export: 2,
  import: 3,
};

/**
 * Every line that uses a symbol, in file and line order; a non-callable symbol's own definition is included.
 * A name only an installed package has stands for that package's symbol.
 */
export function refs(db: ScipDatabase, symbolPattern: string): RefResult[] {
  const match = findFirstSymbolMatch(db, symbolPattern);
  const target = match ?? librarySymbols(db, symbolPattern)[0];
  if (!target) return [];

  const rows = new Map<string, RefResult>();
  if (match && !isFunctionLikeSymbol(match.symbol)) {
    rows.set(`${match.relativePath}:${match.startLine}`, {
      relativePath: match.relativePath,
      line: match.startLine,
      evidence: 'indexed-definition',
    });
  }
  for (const row of referenceRows(db, target)) {
    const key = `${row.relativePath}:${row.line}`;
    if (!rows.has(key)) rows.set(key, row);
  }
  return [...rows.values()].sort((left, right) =>
    left.relativePath === right.relativePath ? left.line - right.line : left.relativePath < right.relativePath ? -1 : 1,
  );
}

/**
 * Lines that call a method of the same name on a value whose type nothing tells, mostly in JavaScript.
 * They may use this one or another.
 */
export function possibleRefs(db: ScipDatabase, symbolPattern: string): { relativePath: string; line: number }[] {
  const symbol = findFirstSymbolMatch(db, symbolPattern)?.symbol;
  const name = symbol && isCallableSymbol(symbol) && nameInFile(symbol).includes('.') && lookupName(symbol);
  return (name ? looseUses(db, name) : []).map(({ file, line }) => ({ relativePath: file, line }));
}

function referenceRows(db: ScipDatabase, target: NamedSymbol): RefResult[] {
  return symbolReferences(db, [target])
    .get(target.symbolId)!
    .sort((left, right) => USE_PRIORITY[left.form] - USE_PRIORITY[right.form])
    .map(({ file, line, form, owner }) => ({
      relativePath: file,
      line,
      evidence: 'indexed-occurrence' as const,
      use: form,
      ...(owner ? { enclosing: nameInFile(owner.symbol) } : {}),
    }));
}
