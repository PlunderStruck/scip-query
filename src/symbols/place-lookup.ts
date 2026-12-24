/** Finds the place in the code that somebody means, which besides a symbol can be a file or what runs under a text. */
import type { ScipDatabase } from '../storage/db.js';
import { getSourceLines } from '../source/source-text.js';
import { handedPlace, placesOf, type Place } from './places.js';
import { fileAt, filesAt } from '../storage/scip-documents.js';
import { placeOfSymbol } from './place-contents.js';
import { resolveSymbol } from './symbol-lookup.js';
import { resolveTarget } from './target.js';
import { callsWithText, isName } from './text-lookup.js';

export function resolvePlace(db: ScipDatabase, text: string): Place | null {
  const [, path, number] = /^(.+):(\d+)$/.exec(text) ?? [];
  const file = path ? fileAt(db, path) : null;
  if (file) return placeAtLine(db, text, file, Number(number) - 1);
  // A route such as `/members/:id` is no name, though its end may look like one.
  const isText = !isName(text) && filesAt(db, text).length === 0;
  const [first, second] = isText ? [handedCalled, placeOfTarget] : [placeOfTarget, handedCalled];
  return first(db, text)[0] ?? second(db, text)[0] ?? null;
}

function placeOfTarget(db: ScipDatabase, text: string): Place[] {
  const target = resolveTarget(db, text);
  if (target && 'symbol' in target) return [placeOfSymbol(db, target.symbol)];
  return target?.files.length === 1 ? [placeOfFile(db, target.files[0]!)] : [];
}

/** What is declared or handed on at a line, or else around it. */
function placeAtLine(db: ScipDatabase, text: string, file: string, line: number): Place {
  const declared = resolveSymbol(db, text).match;
  const place = declared ? placeOfSymbol(db, declared) : placeOfFile(db, file);
  return declared && place.startLine === line ? place : (handedAt(db, place, line) ?? place);
}

function placeOfFile(db: ScipDatabase, file: string): Place {
  const { id } = db.get<{ id: number }>('SELECT id FROM documents WHERE relative_path = ?', file)!;
  return placesOf(db, id, file).file;
}

/** What runs under a text and begins on a line, or stands around it, within a declaration. */
function handedAt(db: ScipDatabase, { documentId, file }: Place, line: number): Place | null {
  const places = placesOf(db, documentId, file);
  const begins = places.inside.find((place) => place.kind === 'handed' && place.startLine === line);
  if (begins) return begins;
  const character = Math.max(0, (getSourceLines(db, file)[line] ?? '').search(/\S/));
  let place: Place | null = places.at({ line, character });
  while (place && place.kind !== 'handed') place = place.around;
  return place;
}

/** What is handed on under a text such as `/pay`, `post('/pay')` or `router.post('/pay')`. Tests come last. */
export const handedCalled = (db: ScipDatabase, text: string): Place[] =>
  callsWithText(db, text).map((call) => handedPlace(db, call.documentId, call.file, call));
