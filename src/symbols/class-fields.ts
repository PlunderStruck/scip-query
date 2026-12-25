/** What making one of a class runs besides its constructor: what its fields start with, as in `queue = createQueue()`. */
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { fileOccurrences } from '../storage/scip-occurrences.js';
import { isUsed, knownPlace, type KnownPlace } from './known-places.js';
import { placesOf, type Place, type Position } from './places.js';

const IS_CLASS = createPerDbCache<number, boolean>();

const isClass = (db: ScipDatabase, { symbol }: Place): boolean =>
  symbol != null &&
  symbol.symbol.endsWith('#') &&
  IS_CLASS.get(
    db,
    symbol.symbolId,
    () =>
      db.get("SELECT 1 FROM global_symbols WHERE id = ? AND documentation LIKE '```ts\nclass %'", symbol.symbolId) !=
      null,
  );

/** Whether something is a field of a class and not a method. */
export const isField = (db: ScipDatabase, { kind, isFunction, around }: Place): boolean =>
  kind === 'declaration' && !isFunction && around != null && isClass(db, around);

const NAMES = createPerDbCache<number, ReadonlyMap<string, Position>>(256);

/** Where a field is named. Its decorators stand before that. */
const nameAt = (db: ScipDatabase, { documentId, file, symbol }: Place): Position | undefined =>
  NAMES.get(db, documentId, () => {
    const names = (fileOccurrences(db, file) ?? []).filter(({ definition }) => definition);
    return new Map(
      names.map(({ symbol: name, startLine, startChar }) => [name, { line: startLine, character: startChar }]),
    );
  }).get(symbol!.symbol);

const isAfter = (at: Position, other: Position): boolean =>
  at.line > other.line || (at.line === other.line && at.character > other.character);

/**
 * Whether what stands somewhere in a field runs as soon as one of the class is made. A decorator runs with the file, and what
 * stands in `() => load()` waits for whoever uses the field, if anything does.
 */
export function isRunByMaking(db: ScipDatabase, field: Place, at: Position): boolean {
  const name = nameAt(db, field);
  if (!name || !isAfter(at, name)) return false;
  return !isUsed(db, field.symbol!.symbolId) || !placesOf(db, field.documentId, field.file).isInFunction(at, field);
}

/** Who runs a call: whoever makes a class for what its fields start with, and otherwise whatever is around the call. */
export function callerAt(db: ScipDatabase, around: Place, at: Position): KnownPlace {
  const handed: Place[] = [];
  let field = around;
  for (; field.kind === 'handed' && field.around; field = field.around) handed.unshift(field);
  if (!isField(db, field)) return knownPlace(db, around);
  // What is handed on under a text runs for that, and says so itself.
  const from = handed[0] ? { line: handed[0].startLine, character: handed[0].startChar } : at;
  if (!isRunByMaking(db, field, from)) return knownPlace(db, around);
  return { place: makerOf(db, field), within: [nameInClass(field), ...handed.map(({ name }) => name)] };
}

/** The constructor of the class that a field is in, or the class when it has none. */
export function makerOf(db: ScipDatabase, { around: owner, documentId, file }: Place): Place {
  const name = `${owner!.symbol!.symbol}\`<constructor>\`().`;
  return placesOf(db, documentId, file).inside.find(({ symbol }) => symbol?.symbol === name) ?? owner!;
}

export const nameInClass = ({ name, around }: Place): string => name.slice(around!.name.length + 1);
