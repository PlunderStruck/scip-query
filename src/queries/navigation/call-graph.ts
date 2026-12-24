import type { ScipDatabase } from '../../storage/db.js';
import type { SymbolMatch } from '../../domain/types.js';
import { classifyFile } from '../../domain/file-kind.js';
import { findFirstSymbolMatch } from '../../symbols/symbol-lookup.js';
import { calleeRows, callerRows, type CallerRow } from '../../symbols/calls.js';
import { nameInFile } from '../../symbols/symbol-parser.js';

/** One end of a call, seen from the other. */
export interface CallEdge {
  symbol: string;
  /** Name within its file; `(module level)` for code outside any declaration. */
  shortName: string;
  /** Where the symbol is declared. */
  file: string;
  /**
   * `possible-call`: the call names a member of an interface or a base class, so another implementation may run.
   * `use`: names it or passes it on without calling it here.
   */
  relationship: 'call' | 'possible-call' | 'use';
  /** Where the first call or use stands, line zero-based. */
  site: { file: string; line: number };
}

export interface CallGraphResult {
  symbol: string;
  shortName: string;
  file: string;
  startLine: number;
  endLine: number;
  /** Declarations that call this one, and files that do so at module level. Tests come last. */
  callers: CallEdge[];
  /** What this one calls. */
  callees: CallEdge[];
}

/** Who calls a symbol or passes it on, and what it calls within its body. */
export function callGraph(db: ScipDatabase, symbolPattern: string): CallGraphResult | null {
  const target = findFirstSymbolMatch(db, symbolPattern);
  if (!target) return null;

  // A use that does not invoke the target still matters when the target is a
  // value that can be passed along and called later. For a type it is only an
  // annotation, which belongs in refs.
  const passable = /(?:\(\+?\d*\))?\.$/.test(target.symbol);
  const callers = usersOf(db, target).filter(({ relationship }) => passable || relationship !== 'use');
  const callees = calleeRows(db, [target])
    .get(target.symbolId)!
    .sort((left, right) => Number(right.certain) - Number(left.certain));

  return {
    symbol: target.symbol,
    shortName: nameInFile(target.symbol),
    file: target.relativePath,
    startLine: target.startLine,
    endLine: target.endLine,
    callers,
    callees: distinct(
      callees.map(({ symbol, file, line, certain }) => ({
        symbol,
        shortName: nameInFile(symbol),
        file,
        relationship: certain ? 'call' : 'possible-call',
        site: { file: target.relativePath, line },
      })),
    ),
  };
}

/** Every declaration that names a symbol, other than to import or re-export it, and files that do so at module level. */
export const usersOf = (db: ScipDatabase, target: SymbolMatch): CallEdge[] =>
  callerRows(db, [target])
    .get(target.symbolId)!
    .map(callerEdge)
    .sort((left, right) => Number(isTest(left)) - Number(isTest(right)));

const callerEdge = ({ symbol, file, line, certain, invokes }: CallerRow): CallEdge => ({
  symbol,
  shortName: symbol === file ? '(module level)' : nameInFile(symbol),
  file,
  relationship: !invokes ? 'use' : certain ? 'call' : 'possible-call',
  site: { file, line },
});

const isTest = ({ file }: CallEdge): boolean => classifyFile(file) === 'test';

/** The first edge to each symbol of a file. */
function distinct(edges: readonly CallEdge[]): CallEdge[] {
  const seen = new Set<string>();
  return edges.filter(({ symbol, file }) => {
    const key = `${symbol}|${file}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
