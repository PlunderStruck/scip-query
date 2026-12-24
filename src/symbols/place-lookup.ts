/** Finds the place in the code that somebody means, which besides a symbol can be a file or what runs under a text. */
import { classifyFile } from '../domain/file-kind.js';
import type { ScipDatabase } from '../storage/db.js';
import { getSourceLines } from '../source/source-text.js';
import { keyedName, placesOf, type Place } from './places.js';
import { fileAt } from '../storage/scip-documents.js';
import { placeOfSymbol } from './place-contents.js';
import { resolveSymbol } from './symbol-lookup.js';
import { resolveTarget } from './target.js';

export function resolvePlace(db: ScipDatabase, text: string): Place | null {
  const [, path, number] = /^(.+):(\d+)$/.exec(text) ?? [];
  const file = path ? fileAt(db, path) : null;
  if (file) return placeAtLine(db, text, file, Number(number) - 1);
  const target = resolveTarget(db, text);
  if (target && 'symbol' in target) return placeOfSymbol(db, target.symbol);
  if (target?.files.length === 1) return placeOfFile(db, target.files[0]!);
  return handedCalled(db, text)[0] ?? null;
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

/** `/pay`, `post('/pay')` and `router.post('/pay')` all mean what is handed on there. Tests come last. */
export function handedCalled(db: ScipDatabase, text: string): Place[] {
  const [, name = '', quoted] = /^(?:([\w.$@]+)\()?["'`]?(.*?)["'`]?\)?$/s.exec(text.trim()) ?? [];
  if (!quoted) return [];
  return db
    .all<{ name: string; key: string; line: number; character: number; file: string; documentId: number }>(
      `SELECT k.name, k.key, k.start_line AS line, k.start_char AS character, d.relative_path AS file, d.id AS documentId
         FROM keyed_calls k JOIN documents d ON d.id = k.document_id
        WHERE k.key = ? ORDER BY k.hands, d.relative_path, k.id`,
      quoted,
    )
    .filter((one) => name === '' || one.name === name || one.name.endsWith(`.${name}`))
    .sort((left, right) => Number(classifyFile(left.file) === 'test') - Number(classifyFile(right.file) === 'test'))
    .flatMap(({ documentId, file, line, character, ...call }) => {
      const place = placesOf(db, documentId, file).inside.find(
        (one) => one.name === keyedName(call.name, call.key) && one.startLine === line && one.startChar === character,
      );
      return place ?? [];
    });
}
