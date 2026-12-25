/** Constants that hold paths which other code asks for, such as `const PATHS = { members: '/api/members' }`. */
import { groupBy } from '../domain/group-by.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache, createPerDbValue } from '../storage/per-db-cache.js';
import { askedPath } from './asked-path.js';
import { isWithin, placesOf, type Place } from './places.js';
import { symbolReferences, type SymbolReference } from './symbol-references.js';
import { asksIn, type Ask } from './text-asks.js';
import { ONLY_ASKS, readCalls, type TextCall } from './text-lookup.js';

/**
 * Whether a path stands in a value that only holds it, and leads nowhere from there: whoever names it there asks for it, and a
 * long list asks for nothing. Where nobody names it, it counts, for code such as `PATHS[kind]` may mean any of them.
 */
export function isOnlyHeld(db: ScipDatabase, ask: Ask): boolean {
  const { call } = ask;
  const place = placesOf(db, call.documentId, call.file).at(ask);
  if (!isValue(place) || askedPath(call)?.isLink !== false) return false;
  return isAskedByName(db, place, call.key) || asksWithin(db, place).length > LONG_LIST;
}

/** A value without functions. */
const isValue = ({ kind, isFunction, holdsCode }: Place): boolean =>
  kind === 'declaration' && !isFunction && !holdsCode;

const LONG_LIST = 20;

/** What a value that some code names asks for in place of that code. */
export const heldBy = (db: ScipDatabase, value: Place): Ask[] =>
  isValue(value) ? asksWithin(db, value).filter((ask) => !isOnlyHeld(db, ask)) : [];

const asksWithin = (db: ScipDatabase, value: Place): Ask[] =>
  asksIn(db, value.documentId).filter((ask) => isWithin(placesOf(db, value.documentId, value.file).at(ask), value));

/** Whether code asks for a path by the name of the value that holds it, as `fetch(PATHS.members)` does. */
function isAskedByName(db: ScipDatabase, { symbol }: Place, path: string): boolean {
  const asks = askedByName(db).get(path);
  if (!asks || !symbol) return false;
  const uses = USES.get(db, symbol.symbolId, () => symbolReferences(db, [symbol]).get(symbol.symbolId)!);
  return asks.some(({ documentId, startLine, endLine }) =>
    uses.some((use) => use.documentId === documentId && use.line >= startLine && use.line <= endLine),
  );
}
const USES = createPerDbCache<number, readonly SymbolReference[]>(256);

/** What asks for paths by the names of constants, by those paths. */
const askedByName = (db: ScipDatabase): ReadonlyMap<string, readonly TextCall[]> =>
  BY_NAME.get(db, () => {
    const asks = readCalls(db, `k.${ONLY_ASKS} AND k.key LIKE '%/%'`);
    return groupBy(
      asks.filter(({ isByName }) => isByName),
      ({ key }) => key,
    );
  });
const BY_NAME = createPerDbValue<ReadonlyMap<string, readonly TextCall[]>>();
