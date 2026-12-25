/** What the code of a place uses, and what stands in it. */
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { loadsFrom, type FileLoad } from '../storage/file-imports.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { isField, isRunByMaking } from './class-fields.js';
import { holds, isPageCode, isWithin, nameWithin, placesOf, type Place, type Position } from './places.js';
import { declarationsNamed } from './symbol-lookup.js';
import { isFile, isKey, nameInFile } from './symbol-parser.js';
import { asksIn, type Ask } from './text-asks.js';
import { documentUses, isInvocation, relayedUses, type DocumentUse } from './symbol-references.js';

export interface Contents {
  /** Places in it that say themselves what they do. */
  parts: Place[];
  /** Uses in the rest of it. */
  direct: DocumentUse[];
  /** Files that the rest of it loads. */
  loads: FileLoad[];
  /** What the rest of it asks for by a text. */
  asks: Ask[];
}

interface Placed<T> {
  one: T;
  place: Place;
}

interface AllPlaced {
  uses: readonly Placed<DocumentUse>[];
  loads: readonly Placed<FileLoad>[];
  asks: readonly Placed<Ask>[];
}
const PLACED = createPerDbCache<number, AllPlaced>(1024);

/** Uses in a place, and what it loads. Those in a method of a class or in a handler belong to that. */
export function contentsOf(db: ScipDatabase, from: Place): Contents {
  const { documentId, file, startLine, endLine } = from;
  const all = PLACED.get(db, documentId, () => {
    const places = placesOf(db, documentId, file);
    const placed = <T extends Position>(one: T): Placed<T> => ({ one, place: places.at(one) });
    const uses = [...documentUses(db, documentId), ...relayedUses(db, documentId)];
    return {
      uses: uses.map(placed),
      loads: loadsFrom(db, [documentId]).map(placed),
      asks: asksIn(db, documentId).map(placed),
    };
  });
  const parts = new Map<string, Place>();
  const directly = <T extends Position>(placed: readonly Placed<T>[]): T[] =>
    placed.flatMap(({ one, place }) => {
      if (one.line < startLine || one.line > endLine || !(isWithin(place, from) || isHandedOn(one, from))) return [];
      const part = partAround(place, from);
      if (part && isPageCode(part) && isPageCode(from)) return [];
      if (part) parts.set(part.id, part);
      return part ? [] : [one];
    });
  const [direct, loads, asks] = [directly(all.uses), directly(all.loads), directly(all.asks)];
  return { parts: [...parts.values()], direct, loads, asks };
}

/** What is handed on is not always a place of its file: a call may only seem to run it, and a function around it runs first. */
const isHandedOn = (at: Position, from: Place): boolean =>
  (from.kind === 'handed' || from.kind === 'given') && holds(from, at);

/** The outermost place around another, within a third, that says itself what it does. */
function partAround(place: Place, from: Place): Place | null {
  const saysItself = ({ kind, holdsCode }: Place): boolean =>
    kind === 'handed' || kind === 'given' || (kind === 'declaration' && holdsCode && !from.isFunction);
  let part: Place | null = null;
  for (let at = place; at.id !== from.id && at.id !== from.around?.id; at = at.around!) {
    // A page inside of another one is no part of that.
    if (part && isPageCode(part) && isPageCode(at)) continue;
    if (saysItself(at)) part = at;
  }
  return part;
}

/**
 * The same without what does not run there: the methods of a class, the functions and classes of a file, and what a field
 * starts with, which whoever makes the class runs. `whole` keeps those.
 */
export function runIn(db: ScipDatabase, place: Place, { whole = false } = {}): Contents {
  const name = place.symbol?.symbol ?? '';
  const own = contentsOf(db, place);
  // What the fields of a class start with is made before the constructor goes on.
  if (name.endsWith('`<constructor>`().') && place.around) return together([startingFields(db, place.around), own]);
  if (whole) return own;
  if (name.endsWith('#')) return startingFields(db, place);
  if (isField(db, place)) return startOf(db, place).waiting;
  if (place.kind === 'file') return { ...own, parts: own.parts.filter((part) => !isWaiting(db, part)) };
  return own;
}

/** What the fields of a class start with. Its decorators and static blocks run with its file, before one is made. */
function startingFields(db: ScipDatabase, owner: Place): Contents {
  const { parts, direct } = contentsOf(db, owner);
  const places = placesOf(db, owner.documentId, owner.file);
  const inPlainFields = direct.filter((use) => {
    const field = places.at(use);
    return isField(db, field) && isRunByMaking(db, field, use);
  });
  const inOthers = parts.filter((part) => isField(db, part)).map((field) => startOf(db, field).run);
  return together([{ parts: [], direct: inPlainFields, loads: [], asks: [] }, ...inOthers]);
}

/** What a field starts with: what runs when one of its class is made, and what waits for whoever uses the field. */
export function startOf(db: ScipDatabase, field: Place): { run: Contents; waiting: Contents } {
  const all = contentsOf(db, field);
  const isRun = (at: Position): boolean => isRunByMaking(db, field, at);
  // `run` in `table = { run() { … } }` waits for whoever calls it by that name.
  const isPart = ({ kind, startLine, startChar }: Place): boolean =>
    kind !== 'declaration' && isRun({ line: startLine, character: startChar });
  const those = (when: boolean): Contents => ({
    parts: all.parts.filter((part) => isPart(part) === when),
    direct: all.direct.filter((use) => isRun(use) === when),
    loads: all.loads.filter((load) => isRun(load) === when),
    asks: all.asks.filter((ask) => isRun(ask) === when),
  });
  return { run: those(true), waiting: those(false) };
}

const together = (all: readonly Contents[]): Contents => ({
  parts: all.flatMap(({ parts }) => parts),
  direct: all.flatMap(({ direct }) => direct),
  loads: all.flatMap(({ loads }) => loads),
  asks: all.flatMap(({ asks }) => asks),
});

/** Functions, classes and tables of functions, and values such as `lazy(() => import('./page'))`, which load it once somebody needs them. */
const isWaiting = (db: ScipDatabase, part: Place): boolean => part.kind === 'declaration' && !isMadeWithFile(db, part);

/** Whether loading a file runs what makes a value in it. */
export const isMadeWithFile = (db: ScipDatabase, value: Place): boolean =>
  value.isMade && value.around?.kind === 'file' && allIn(db, value).loads.length === 0;

/** Whether code in a value, such as the functions of an object, calls something of the project outside of it, or loads a file. */
export function goesOn(db: ScipDatabase, value: Place): boolean {
  const { uses, loads } = allIn(db, value, runIn(db, value));
  if (loads.length > 0) return true;
  const inside = uses.filter(({ form }) => isInvocation(form));
  const declared = declarationsNamed(db, [...new Set(inside.map(({ symbol }) => symbol))]);
  return [...declared.values()].some((match) => !isWithin(placeOfSymbol(db, match), value));
}

function allIn(
  db: ScipDatabase,
  place: Place,
  { parts, direct, loads } = contentsOf(db, place),
): { uses: DocumentUse[]; loads: FileLoad[] } {
  const inside = parts.map((part) => allIn(db, part));
  return {
    uses: [...direct, ...inside.flatMap(({ uses }) => uses)],
    loads: [...loads, ...inside.flatMap((one) => one.loads)],
  };
}

/** The place that declares a symbol. A parameter or a key covers no more than its name. */
export function placeOfSymbol(db: ScipDatabase, match: SymbolMatch): Place {
  const places = placesOf(db, match.documentId, match.relativePath);
  const known = isFile(match.symbol) ? places.file : places.of(match.symbolId);
  if (known) return known;
  const { startLine, startChar = 0, endLine, endChar = 0 } = match;
  const around = places.at({ line: startLine, character: startChar });
  const name = nameInFile(match.symbol);
  return {
    id: match.symbol,
    kind: 'declaration',
    name: isKey(match.symbol) ? nameWithin(around, name) : name,
    file: match.relativePath,
    documentId: match.documentId,
    ...{ startLine, startChar, endLine, endChar },
    around,
    symbol: match,
    isFunction: false,
    holdsCode: false,
    isMade: false,
  };
}
