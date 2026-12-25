/** The names that people know code by, which is not always that of the innermost thing around it. */
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import type { Place } from './places.js';
import { UNNAMED_MEMBER } from './symbol-parser.js';
import { methodOf } from './text-lookup.js';

export interface KnownPlace {
  place: Place;
  /** Calls that hand it on. */
  within: string[];
}

/**
 * The place that people know some code by, with the calls that hand it on. `{ setup() { … } }` belongs to what the
 * object is given to, unless something uses `setup` by its name.
 */
export function knownPlace(db: ScipDatabase, from: Place): KnownPlace {
  const handed: Place[] = [];
  let place = from;
  for (; place.around && !isKnown(db, place); place = place.around) if (place.kind === 'handed') handed.unshift(place);
  // Outside any declaration, what is handed on is all there is to name.
  if (place.kind === 'file') {
    const innermost = handed.pop();
    return { place: innermost ?? place, within: handed.map(({ name }) => name) };
  }
  const decorators: string[] = [];
  for (let at = place.around; at?.kind === 'decorated'; at = at.around) decorators.unshift(at.name);
  // Next to `@Post('/pay')`, others such as `@Summary('Pays')` say nothing about when it runs.
  const requests = decorators.filter((name) => methodOf({ name: name.replace(/\(.*$/s, '') }) !== undefined);
  return { place, within: [...(requests.length > 0 ? requests : decorators), ...handed.map(({ name }) => name)] };
}

/** Whether people know some code by itself, unlike what a call is handed. */
export const isKnown = (db: ScipDatabase, { kind, id, symbol }: Place): boolean =>
  kind === 'given' || (kind === 'declaration' && (!UNNAMED_MEMBER.test(id) || isUsed(db, symbol!.symbolId)));

const USED = createPerDbCache<number, boolean>();

/** Whether something uses a symbol by its name. */
export const isUsed = (db: ScipDatabase, symbolId: number): boolean =>
  USED.get(db, symbolId, () => db.get('SELECT 1 FROM mentions WHERE symbol_id = ? AND role = 0', symbolId) != null);
