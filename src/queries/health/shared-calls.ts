import type { SymbolMatch } from '../../domain/types.js';
import type { ScipDatabase } from '../../storage/db.js';
import { createPerDbCache } from '../../storage/per-db-cache.js';
import { documentUses, isInvocation, symbolReferences, type DocumentUse } from '../../symbols/symbol-references.js';

/** A function that calls much of what another one calls. */
export interface SharedCalls {
  caller: SymbolMatch;
  /** What both call, rarest first. */
  shared: string[];
  /** How many other things it calls. */
  others: number;
  /** How much of what the other function calls it calls as well, from 0 to 1. Things few functions call count for more. */
  share: number;
}

/** With fewer calls in common, two functions share them by chance. */
const LEAST_CALLS = 3;
const LEAST_SHARE = 0.7;
/** Of the calls a function makes, this part has to be shared for it to be doing the same thing. */
const LEAST_FOCUS = 0.4;
/** Things used in more places than this say nothing about who else calls them. */
const COMMON = 400;

/** What a function calls, constructs or renders itself, without functions declared in it. */
export const callsOf = (db: ScipDatabase, { documentId, symbolId }: SymbolMatch): ReadonlySet<string> =>
  CALLS.get(db, documentId, () => {
    const calls = new Map<number, Set<string>>();
    for (const { symbol, form, owner } of documentUses(db, documentId)) {
      if (!owner || symbol === owner.symbol || !isCall(form)) continue;
      const known = calls.get(owner.symbolId);
      if (known) known.add(symbol);
      else calls.set(owner.symbolId, new Set([symbol]));
    }
    return calls;
  }).get(symbolId) ?? new Set();

/** Handlers below the same decorators need not do the same. */
const isCall = (form: DocumentUse['form']): boolean => isInvocation(form) && form !== 'decorator';

/** The calls of every function in a document. */
const CALLS = createPerDbCache<number, ReadonlyMap<number, Set<string>>>(1024);

/** Functions that call the same things without calling the target itself, closest first. */
export function functionsWithSameCalls(
  db: ScipDatabase,
  target: SymbolMatch,
  covers: (file: string) => boolean,
): SharedCalls[] {
  const calls = weighedCalls(db, callsOf(db, target));
  if (calls.length < LEAST_CALLS) return [];
  const total = calls.reduce((sum, { weight }) => sum + weight, 0);
  const rare = calls.filter(({ places }) => places <= COMMON);
  const callers = new Map<number, { caller: SymbolMatch; weight: number }>();
  const uses = symbolReferences(db, rare);
  for (const { symbolId, weight } of rare) {
    const users = new Map<number, SymbolMatch>();
    for (const { form, owner } of uses.get(symbolId)!)
      if (owner && owner.symbolId !== target.symbolId && isCall(form) && covers(owner.relativePath))
        users.set(owner.symbolId, owner);
    for (const caller of users.values()) {
      const known = callers.get(caller.symbolId);
      if (known) known.weight += weight;
      else callers.set(caller.symbolId, { caller, weight });
    }
  }
  const common = total - rare.reduce((sum, { weight }) => sum + weight, 0);
  return [...callers.values()]
    .filter(({ weight }) => weight + common >= total * LEAST_SHARE)
    .flatMap(({ caller }) => {
      const theirs = callsOf(db, caller);
      const both = calls.filter(({ symbol }) => theirs.has(symbol));
      const share = both.reduce((sum, { weight }) => sum + weight, 0) / total;
      if (both.length < LEAST_CALLS || share < LEAST_SHARE || both.length < theirs.size * LEAST_FOCUS) return [];
      if (theirs.has(target.symbol)) return [];
      return { caller, shared: both.map(({ symbol }) => symbol), others: theirs.size - both.length, share };
    })
    .sort((left, right) => right.share - left.share || left.others - right.others);
}

interface WeighedCall {
  symbol: string;
  symbolId: number;
  /** In how many parts of the project it is used. */
  places: number;
  weight: number;
}

function weighedCalls(db: ScipDatabase, calls: ReadonlySet<string>): WeighedCall[] {
  const { all } = db.get<{ all: number }>('SELECT COUNT(*) AS "all" FROM chunks')!;
  return [...db.symbolIds(calls)]
    .map(([symbol, symbolId]) => {
      const { places } = db.get<{ places: number }>(
        'SELECT COUNT(*) AS places FROM mentions WHERE symbol_id = ? AND role = 0',
        symbolId,
      )!;
      return { symbol, symbolId, places, weight: Math.log(1 + all / Math.max(1, places)) };
    })
    .sort((left, right) => right.weight - left.weight);
}
