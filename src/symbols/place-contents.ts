/** What the code of a place uses, and what stands in it. */
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { loadsFrom, type FileLoad } from '../storage/file-imports.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { holds, isWithin, nameWithin, placesOf, type Place, type Position } from './places.js';
import { declarationsNamed } from './symbol-lookup.js';
import { isFile, isKey, nameInFile } from './symbol-parser.js';
import { documentUses, isInvocation, relayedUses, type DocumentUse } from './symbol-references.js';

export interface Contents {
  /** Places in it that say themselves what they do. */
  parts: Place[];
  /** Uses in the rest of it. */
  direct: DocumentUse[];
  /** Files that the rest of it loads. */
  loads: FileLoad[];
}

interface Placed<T> {
  one: T;
  place: Place;
}

const PLACED = createPerDbCache<number, { uses: readonly Placed<DocumentUse>[]; loads: readonly Placed<FileLoad>[] }>(
  1024,
);

/** Uses in a place, and what it loads. Those in a method of a class or in a handler belong to that. */
export function contentsOf(db: ScipDatabase, from: Place): Contents {
  const { documentId, file, startLine, endLine } = from;
  const all = PLACED.get(db, documentId, () => {
    const places = placesOf(db, documentId, file);
    const placed = <T extends Position>(one: T): Placed<T> => ({ one, place: places.at(one) });
    const uses = [...documentUses(db, documentId), ...relayedUses(db, documentId)];
    return { uses: uses.map(placed), loads: loadsFrom(db, [documentId]).map(placed) };
  });
  const parts = new Map<string, Place>();
  const directly = <T extends Position>(placed: readonly Placed<T>[]): T[] =>
    placed.flatMap(({ one, place }) => {
      if (one.line < startLine || one.line > endLine || !(isWithin(place, from) || isHandedOn(one, from))) return [];
      const part = partAround(place, from);
      if (part) parts.set(part.id, part);
      return part ? [] : [one];
    });
  const [direct, loads] = [directly(all.uses), directly(all.loads)];
  return { parts: [...parts.values()], direct, loads };
}

/** What is handed on is not always a place of its file: a call may only seem to run it, and a function around it runs first. */
const isHandedOn = (at: Position, from: Place): boolean =>
  (from.kind === 'handed' || from.kind === 'given') && holds(from, at);

/** The outermost place around another, within a third, that says itself what it does. */
function partAround(place: Place, from: Place): Place | null {
  let part: Place | null = null;
  for (let at = place; at.id !== from.id && at.id !== from.around?.id; at = at.around!)
    if (at.kind === 'handed' || at.kind === 'given' || (at.kind === 'declaration' && at.holdsCode && !from.isFunction))
      part = at;
  return part;
}

/** The same without what waits to be called: the methods of a class, or the functions and classes of a file. */
export function runIn(db: ScipDatabase, place: Place): Contents {
  const name = place.symbol?.symbol ?? '';
  const own = contentsOf(db, place);
  if (name.endsWith('#')) return { ...own, parts: [] };
  if (place.kind === 'file') return { ...own, parts: own.parts.filter((part) => !isWaiting(db, part)) };
  if (!name.endsWith('`<constructor>`().') || !place.around) return own;
  // What the fields of a class start with is made before the constructor goes on.
  return { ...own, direct: [...contentsOf(db, place.around).direct, ...own.direct] };
}

/** Functions, classes and tables of functions, and values such as `lazy(() => import('./page'))`, which load it once somebody needs them. */
const isWaiting = (db: ScipDatabase, part: Place): boolean => part.kind === 'declaration' && !isMadeWithFile(db, part);

/** Whether loading a file runs what makes a value in it. */
export const isMadeWithFile = (db: ScipDatabase, value: Place): boolean =>
  value.isMade && value.around?.kind === 'file' && allIn(db, value).loads.length === 0;

/** Whether code in a value, such as the functions of an object, calls something of the project outside of it, or loads a file. */
export function goesOn(db: ScipDatabase, value: Place): boolean {
  const { uses, loads } = allIn(db, value);
  if (loads.length > 0) return true;
  const inside = uses.filter(({ form }) => isInvocation(form));
  const declared = declarationsNamed(db, [...new Set(inside.map(({ symbol }) => symbol))]);
  return [...declared.values()].some((match) => !isWithin(placeOfSymbol(db, match), value));
}

function allIn(db: ScipDatabase, place: Place): { uses: DocumentUse[]; loads: FileLoad[] } {
  const { parts, direct, loads } = contentsOf(db, place);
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
