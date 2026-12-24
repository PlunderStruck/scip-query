import type { ScipDatabase } from '../../storage/db.js';
import { findFirstSymbolMatch } from '../../symbols/symbol-lookup.js';
import {
  calleeEvidenceStrength,
  calleeRows,
  callerRows,
  type CalleeRow,
  type CallEvidence,
  type CallerRow,
} from '../../symbols/calls.js';
import { nameInFile } from '../../symbols/symbol-parser.js';

export interface CallGraphEvidenceRow {
  symbol: string;
  shortName: string;
  file: string;
  relationship: 'resolved-call' | 'source-call-candidate' | 'reference-candidate';
  evidenceStrength: 'exact' | 'candidate';
  evidenceSource: CallEvidence;
  /** Zero-based line of the first use inside the caller, or of the call inside the target. */
  line: number;
  /** `render` when the edge is a rendered component element (`<Child />`) rather than a call expression. */
  interaction?: 'render';
}

export interface CallGraphResult {
  symbol: string;
  shortName: string;
  /** Declarations that call this one, and files that do so at module level. */
  callers: CallGraphEvidenceRow[];
  /** What this one calls. */
  callees: CallGraphEvidenceRow[];
  coverage: {
    scope: 'indexed-static-call-graph';
    blindSpots: string[];
  };
}

/**
 * Build a call graph for a symbol: who calls it (incoming) and
 * what it calls (outgoing).
 *
 * Incoming: declarations that call this symbol or pass it on, and files that do so at module level.
 * Outgoing: symbols called within this symbol's body.
 */
export function callGraph(db: ScipDatabase, symbolPattern: string): CallGraphResult | null {
  const target = findFirstSymbolMatch(db, symbolPattern);
  if (!target) return null;

  // A use that does not invoke the target still matters when the target is a
  // value that can be passed along and called later. For a type it is only an
  // annotation, which belongs in refs.
  const passable = /(?:\(\+?\d*\))?\.$/.test(target.symbol);
  const callers = callerRows(db, [target])
    .get(target.symbolId)!
    .filter((caller) => caller.invokes || passable);
  const callees = distinct(
    calleeRows(db, [target])
      .get(target.symbolId)!
      .sort((left, right) => Number(isExact(right.source)) - Number(isExact(left.source))),
  );

  return {
    symbol: target.symbol,
    shortName: nameInFile(target.symbol),
    callers: callers.map(callerEvidenceRow),
    callees: callees.map(calleeEvidenceRow),
    coverage: {
      scope: 'indexed-static-call-graph',
      blindSpots: [
        'dynamic dispatch and reflection',
        'calls into packages outside this project',
        'candidate rows rest on imports or an interface member rather than on the function that runs',
      ],
    },
  };
}

function callerEvidenceRow({ symbol, file, source, line, invokes }: CallerRow): CallGraphEvidenceRow {
  return {
    symbol,
    shortName: symbol === file ? '(module level)' : nameInFile(symbol),
    file,
    relationship: !invokes ? 'reference-candidate' : isExact(source) ? 'resolved-call' : 'source-call-candidate',
    evidenceStrength: invokes ? calleeEvidenceStrength(source) : 'candidate',
    evidenceSource: source,
    line,
  };
}

function calleeEvidenceRow({ symbol, file, source, line, kind }: CalleeRow): CallGraphEvidenceRow {
  return {
    symbol,
    shortName: nameInFile(symbol),
    file,
    relationship: isExact(source) ? 'resolved-call' : 'source-call-candidate',
    evidenceStrength: calleeEvidenceStrength(source),
    evidenceSource: source,
    line,
    ...(kind === 'jsx-render' && { interaction: 'render' }),
  };
}

const isExact = (source: CallEvidence): boolean => calleeEvidenceStrength(source) === 'exact';

/** One row for each symbol of a file, the first of them. */
function distinct<T extends { symbol: string; file: string }>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  return rows.filter(({ symbol, file }) => {
    const key = `${symbol}|${file}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
