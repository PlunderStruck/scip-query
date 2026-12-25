/** Finds the place in the code that somebody means, which besides a symbol can be a file or code that a call or an object holds. */
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { functionsWhere, type FunctionRow } from '../storage/function-rows.js';
import { getSourceLines } from '../source/source-text.js';
import { calledAs, codeRunningFor, filledBy, runningFor } from './dispatch-declarations.js';
import { type FilePlaces, handedPlace, isWithin, placesOf, type Place } from './places.js';
import { fileAt, filesAt } from '../storage/scip-documents.js';
import { placeOfSymbol } from './place-contents.js';
import { resolveSymbol } from './symbol-lookup.js';
import { symbolReferences } from './symbol-references.js';
import { isKey } from './symbol-parser.js';
import { resolveTarget } from './target.js';
import { callsWithText, isName } from './text-lookup.js';

export function resolvePlace(db: ScipDatabase, text: string): Place | null {
  const [, path, number] = /^(.+):(\d+)$/.exec(text) ?? [];
  const file = path ? fileAt(db, path) : null;
  if (file) return placeAtLine(db, text, file, Number(number) - 1);
  // A route such as `/members/:id` is no name, though its end may look like one.
  const isText = !isName(text) && filesAt(db, text).length === 0;
  const ways = isText ? [handedCalled, placeOfTarget] : [placeOfTarget, handedCalled];
  for (const placesCalled of [...ways, givenCalled, aroundInner]) {
    const [first] = placesCalled(db, text);
    if (first) return first;
  }
  return null;
}

/**
 * Functions by the line they start on or by what reports call them, also behind the path of their file. That finds
 * those that no other code can name: `renderAll.shapes.forEach()` and `renderAll.isVisible`.
 */
export function innerFunctions(db: ScipDatabase, text: string): FunctionRow[] {
  const find = (file: string, condition: string, value: string | number): FunctionRow[] =>
    functionsWhere(db, `d.relative_path = ? AND ${condition}`, file, value);
  const [, path, number] = /^(.+):(\d+)$/.exec(text) ?? [];
  const file = path ? fileAt(db, path) : null;
  if (file) return find(file, 'f.start_line = ?', Number(number) - 1);
  const [, folder = '', name] = /^(?:(.+)\/)?([^/]+)$/.exec(text.trim()) ?? [];
  if (!name) return [];
  const [owner] = name.split('.');
  const { match, candidates } = resolveSymbol(db, folder ? `${folder}/${owner}` : owner!);
  const files = [match, ...candidates].flatMap((one) => one?.relativePath ?? []);
  // Outside of any declaration they start with what is called there.
  const around = folder ? filesAt(db, folder) : [];
  return [...new Set([...(around.length === 1 ? around : []), ...files])].flatMap((one) =>
    find(one, 'f.name = ?', name),
  );
}

const aroundInner = (db: ScipDatabase, text: string): Place[] =>
  innerFunctions(db, text).map(({ file, startLine, startColumn }) =>
    placesIn(db, file).at({ line: startLine, character: startColumn }),
  );

function placeOfTarget(db: ScipDatabase, text: string): Place[] {
  const target = resolveTarget(db, text);
  if (target && 'symbol' in target) return [placeMeant(db, target.symbol)];
  return target?.files.length === 1 ? [placeOfFile(db, target.files[0]!)] : [];
}

/** The key of an object stands for the function written there, when it never holds another. */
function placeMeant(db: ScipDatabase, symbol: SymbolMatch): Place {
  if (isKey(symbol.symbol) && runningFor(db, [symbol]).get(symbol.symbolId)!.length === 0) {
    const [code, ...others] = codeRunningFor(db, [symbol]).get(symbol.symbolId) ?? [];
    const place = code && others.length === 0 && placesOf(db, code.documentId, code.file).given(code);
    if (place) return place;
  }
  return placeOfSymbol(db, symbol);
}

/** What begins on a line, or else the innermost place around it. */
function placeAtLine(db: ScipDatabase, text: string, file: string, line: number): Place {
  const declared = resolveSymbol(db, text).match;
  const place = declared && placeMeant(db, declared);
  const places = placesIn(db, file);
  if (place?.startLine === line && !isPlainKey(place)) return place;
  const begins = places.running.find(({ startLine }) => startLine === line);
  if (begins) return begins;
  const character = Math.max(0, (getSourceLines(db, file)[line] ?? '').search(/\S/));
  const around = places.at({ line, character });
  return around.kind === 'file' && place ? place : around;
}

/** A key that says nothing about what runs, as in `{ id: 1 }`. */
const isPlainKey = ({ kind, symbol, holdsCode }: Place): boolean =>
  kind === 'declaration' && !holdsCode && isKey(symbol!.symbol);

const placeOfFile = (db: ScipDatabase, file: string): Place => placesIn(db, file).file;

function placesIn(db: ScipDatabase, file: string): FilePlaces {
  const { id } = db.get<{ id: number }>('SELECT id FROM documents WHERE relative_path = ?', file)!;
  return placesOf(db, id, file);
}

/** What is handed on under a text such as `/pay`, `post('/pay')` or `src/web.ts/router.post('/pay')`. Tests come last. */
export function handedCalled(db: ScipDatabase, text: string): Place[] {
  const [, path, rest] = /^([^("'`]+\.[cm]?[jt]sx?)\/(.+)$/s.exec(text.trim()) ?? [];
  const files = path ? filesAt(db, path) : [];
  const calls = files.length > 0 ? callsWithText(db, rest!).filter(({ file }) => files.includes(file)) : [];
  return (calls.length > 0 ? calls : callsWithText(db, text)).map((call) =>
    handedPlace(db, call.documentId, call.file, call),
  );
}

/** Code that fills a property, by what is around it: `actionFlip.perform` in `const actionFlip = register({ perform() { … } })`. */
export function givenCalled(db: ScipDatabase, text: string): Place[] {
  const [, around, name] = /^(.+)\.([\w$]+)$/.exec(text.trim()) ?? [];
  const owner = around ? resolveSymbol(db, around).match : null;
  if (!owner) return [];
  const whole = placeOfSymbol(db, owner);
  return placesOf(db, owner.documentId, owner.relativePath).running.filter(
    (place) => place.kind === 'given' && place.name.endsWith(`.${name}`) && isWithin(place, whole),
  );
}

/** The property that code without a name of its own fills, by which whoever runs it calls it. */
export function propertyFilledBy(db: ScipDatabase, text: string): SymbolMatch | null {
  const { match } = resolveSymbol(db, text);
  // The object may have a type of its own, by whose name nobody uses it.
  if (match && !(isKey(match.symbol) && symbolReferences(db, [match]).get(match.symbolId)!.length === 0)) return null;
  if (match) return calledAs(db, [match]).get(match.symbolId)![0] ?? null;
  const [code] = givenCalled(db, text);
  return (code && filledBy(db, code)[0]) ?? null;
}
