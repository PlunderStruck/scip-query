import { count } from '../../domain/wording.js';
import type { ScipDatabase } from '../../storage/db.js';
import { pathScope } from '../../storage/scip-documents.js';
import { findFirstSymbolMatch } from '../../symbols/symbol-lookup.js';
import { dispatchDeclarations } from '../../symbols/dispatch-declarations.js';
import { symbolReferences } from '../../symbols/symbol-references.js';
import type { SymbolMatch } from '../../domain/types.js';
import { nameInFile } from '../../symbols/symbol-parser.js';

export interface AffectedResult {
  symbol: string;
  shortName: string;
  file: string;
  depth: number;
}

export interface PossibleImpactCoverage {
  status: 'accounted' | 'bounded' | 'incomplete';
  maxDepth: number;
  reachedDepth: number;
  remainingFrontierSymbols: number;
  reasons: string[];
}

export interface PossibleImpactClosureResult {
  rows: AffectedResult[];
  coverage: PossibleImpactCoverage;
}

const MODULE_LEVEL = '(module level)';

/**
 * Everything that may consume a symbol: depth 1 uses it directly, depth 2 uses
 * a depth-1 consumer, and so on. Rows are possible impacts, not predicted failures.
 */
export function affected(
  db: ScipDatabase,
  symbolPattern: string,
  { maxDepth = 5, scope }: { maxDepth?: number; scope?: string } = {},
): PossibleImpactClosureResult {
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0)
    throw new RangeError('Impact depth must be a non-negative safe integer.');
  const match = findFirstSymbolMatch(db, symbolPattern);
  if (match) return impactClosure(db, match, maxDepth, scope);
  return {
    rows: [],
    coverage: {
      status: 'incomplete',
      maxDepth,
      reachedDepth: 0,
      remainingFrontierSymbols: 0,
      reasons: ['The requested symbol could not be resolved.'],
    },
  };
}

/**
 * Reverse closure over compiler-bound uses. Every use except an import or
 * re-export makes its enclosing declaration a consumer; module-level code has
 * no name others can use, so its file ends that path.
 */
function impactClosure(
  db: ScipDatabase,
  target: SymbolMatch,
  maxDepth: number,
  scope: string | undefined,
): PossibleImpactClosureResult {
  const depths = new Map<number, number>([[target.symbolId, 0]]);
  const reached: SymbolMatch[] = [target];
  const moduleFiles = new Map<string, number>();
  let frontier: SymbolMatch[] = [target];
  let depth = 0;
  while (frontier.length > 0 && depth < maxDepth) {
    depth++;
    const next: SymbolMatch[] = [];
    // A member is also reached through every interface or base class member it implements.
    const queried = [...frontier, ...[...dispatchDeclarations(db, frontier).values()].flat()];
    for (const uses of symbolReferences(db, queried).values()) {
      for (const { form, owner, file } of uses) {
        if (form === 'import' || form === 'export') continue;
        if (!owner) {
          if (!moduleFiles.has(file)) moduleFiles.set(file, depth);
        } else if (!depths.has(owner.symbolId)) {
          depths.set(owner.symbolId, depth);
          next.push(owner);
        }
      }
    }
    reached.push(...next);
    frontier = next;
  }
  const inScope = pathScope(db, scope);
  const rows: AffectedResult[] = [
    ...reached.slice(1).map((symbol) => ({
      symbol: symbol.symbol,
      shortName: nameInFile(symbol.symbol),
      file: symbol.relativePath,
      depth: depths.get(symbol.symbolId)!,
    })),
    ...[...moduleFiles].map(([file, fileDepth]) => ({
      symbol: file,
      shortName: MODULE_LEVEL,
      file,
      depth: fileDepth,
    })),
  ].filter((row) => inScope(row.file));
  rows.sort(
    (a, b) =>
      a.depth - b.depth ||
      a.file.localeCompare(b.file) ||
      a.shortName.localeCompare(b.shortName) ||
      a.symbol.localeCompare(b.symbol),
  );
  const reasons =
    frontier.length > 0
      ? [
          `${count(frontier.length, 'symbol')} at depth ${maxDepth} may have further consumers; raise --max-depth or use --full.`,
        ]
      : ['Every consumer in the index has been followed.'];
  return {
    rows,
    coverage: {
      status: frontier.length > 0 ? 'bounded' : 'accounted',
      maxDepth,
      reachedDepth: depth,
      remainingFrontierSymbols: frontier.length,
      reasons,
    },
  };
}
