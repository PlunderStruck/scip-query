/** What the code of a place uses, and what stands in it. */
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { holds, isWithin, nameWithin, placesOf, type Place } from './places.js';
import { declarationsNamed } from './symbol-lookup.js';
import { isKey, nameInFile } from './symbol-parser.js';
import { documentUses, isInvocation, relayedUses, type DocumentUse } from './symbol-references.js';

export interface Contents {
  /** Places in it that say themselves what they do. */
  parts: Place[];
  /** Uses in the rest of it. */
  direct: DocumentUse[];
}

const PLACED_USES = createPerDbCache<number, readonly { use: DocumentUse; place: Place }[]>(1024);

/** Uses in a place. Those in a method of a class or in a handler belong to that. */
export function contentsOf(db: ScipDatabase, from: Place): Contents {
  const { documentId, file, startLine, endLine } = from;
  const all = PLACED_USES.get(db, documentId, () => {
    const places = placesOf(db, documentId, file);
    const uses = [...documentUses(db, documentId), ...relayedUses(db, documentId)];
    return uses.map((use) => ({ use, place: places.at(use) }));
  });
  const parts = new Map<string, Place>();
  const direct: DocumentUse[] = [];
  for (const { use, place } of all) {
    if (use.line < startLine || use.line > endLine || !(isWithin(place, from) || isHandedOn(use, from))) continue;
    const part = partAround(place, from);
    if (part) parts.set(part.id, part);
    else direct.push(use);
  }
  return { parts: [...parts.values()], direct };
}

/** What is handed on is not always a place of its file: a call may only seem to run it, and a function around it runs first. */
const isHandedOn = (use: DocumentUse, from: Place): boolean =>
  (from.kind === 'handed' || from.kind === 'given') && holds(from, use);

/** The outermost place around another, within a third, that says itself what it does. */
function partAround(place: Place, from: Place): Place | null {
  let part: Place | null = null;
  for (let at = place; at.id !== from.id && at.id !== from.around?.id; at = at.around!)
    if (at.kind === 'handed' || at.kind === 'given' || (at.kind === 'declaration' && at.holdsCode && !from.isFunction))
      part = at;
  return part;
}

/** The same without what stands in a class and waits to be called. */
export function runIn(db: ScipDatabase, place: Place): Contents {
  const name = place.symbol?.symbol ?? '';
  if (name.endsWith('#')) return { parts: [], direct: contentsOf(db, place).direct };
  const own = contentsOf(db, place);
  if (!name.endsWith('`<constructor>`().') || !place.around) return own;
  // What the fields of a class start with is made before the constructor goes on.
  return { ...own, direct: [...contentsOf(db, place.around).direct, ...own.direct] };
}

/** Whether code in a value, such as the functions of an object, calls something of the project outside of it. */
export function goesOn(db: ScipDatabase, value: Place): boolean {
  const inside = usesIn(db, value).filter(({ form }) => isInvocation(form));
  const declared = declarationsNamed(db, [...new Set(inside.map(({ symbol }) => symbol))]);
  return [...declared.values()].some((match) => !isWithin(placeOfSymbol(db, match), value));
}

const usesIn = (db: ScipDatabase, place: Place): DocumentUse[] => {
  const { parts, direct } = contentsOf(db, place);
  return [...direct, ...parts.flatMap((part) => usesIn(db, part))];
};

/** The place that declares a symbol. A parameter or a key covers no more than its name. */
export function placeOfSymbol(db: ScipDatabase, match: SymbolMatch): Place {
  const places = placesOf(db, match.documentId, match.relativePath);
  const known = places.of(match.symbolId);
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
  };
}
