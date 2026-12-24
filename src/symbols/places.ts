/** Files taken apart into the stretches of code that have a name: declarations, and code handed on under a text. */
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { occurrencesNear } from '../storage/scip-occurrences.js';
import { declarationRanges, INSIDE_SIGNATURE } from './declaration-owner.js';
import { isAccessor, nameInFile, UNNAMED_MEMBER } from './symbol-parser.js';

interface Position {
  line: number;
  character: number;
}

/** Lines and characters count from zero. */
export interface Place {
  /** The symbol, the path of a file, or for code without either its path and where it starts. */
  id: string;
  /**
   * `handed`: what a call such as `router.post('/pay', …)` hands on, which runs whenever that is.
   * `decorated`: a declaration below a decorator such as `@Post('/pay')`, once more.
   */
  kind: 'file' | 'declaration' | 'handed' | 'decorated';
  name: string;
  file: string;
  documentId: number;
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
  /** What it stands in. */
  around: Place | null;
  symbol: SymbolMatch | null;
  isFunction: boolean;
  /** Functions stand in it, as in a class or an object with methods. */
  holdsCode: boolean;
}

/** The named places of one file. */
export class FilePlaces {
  constructor(
    readonly file: Place,
    /** By where they start, outer ones first. */
    readonly inside: readonly Place[],
  ) {}

  /** The innermost place around a position. */
  at({ line, character }: Position): Place {
    let low = 0;
    let high = this.inside.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const { startLine, startChar } = this.inside[middle]!;
      if (startLine > line || (startLine === line && startChar > character)) high = middle;
      else low = middle + 1;
    }
    let place = this.inside[low - 1] ?? this.file;
    while (place.around && !holds(place, { line, character })) place = place.around;
    return place;
  }

  of(symbolId: number): Place | null {
    return this.inside.find(({ symbol }) => symbol?.symbolId === symbolId) ?? null;
  }
}

const PLACES = createPerDbCache<number, FilePlaces>();

export function placesOf(db: ScipDatabase, documentId: number, file: string): FilePlaces {
  return PLACES.get(db, documentId, () => {
    const whole: Place = {
      id: file,
      kind: 'file',
      name: '(module level)',
      file,
      documentId,
      ...{ startLine: 0, startChar: 0, endLine: Infinity, endChar: 0 },
      around: null,
      symbol: null,
      isFunction: false,
      holdsCode: true,
    };
    const functions = db.all<Position & { id: number | null }>(
      'SELECT symbol_id AS id, start_line AS line, start_char AS character FROM functions WHERE document_id = ?',
      documentId,
    );
    const inside = nested(whole, [
      ...keyedCalls(db, documentId, file, whole),
      ...declaredPlaces(db, whole, new Set(functions.map(({ id }) => id))),
    ]);
    const places = new FilePlaces(whole, inside);
    markCode([...functions.map((position) => places.at(position)), ...inside.filter((one) => one.kind === 'handed')]);
    return places;
  });
}

const declaredPlaces = (db: ScipDatabase, whole: Place, functions: ReadonlySet<number | null>): Place[] =>
  declarationRanges(db, whole.documentId, whole.file)
    .filter(({ symbol }) => !INSIDE_SIGNATURE.test(symbol))
    .map(({ parent: _, ...symbol }) => {
      const { startLine, startChar, endLine, endChar } = symbol;
      return {
        id: symbol.symbol,
        kind: 'declaration',
        name: nameInFile(symbol.symbol),
        file: whole.file,
        documentId: whole.documentId,
        ...{ startLine, startChar, endLine, endChar },
        around: whole,
        symbol,
        isFunction: functions.has(symbol.symbolId),
        holdsCode: false,
      };
    });

/** Puts places in the order of the code and says of each what it stands in. */
function nested(whole: Place, places: readonly Place[]): Place[] {
  const ordered = [...places].sort(
    (left, right) =>
      left.startLine - right.startLine ||
      left.startChar - right.startChar ||
      right.endLine - left.endLine ||
      right.endChar - left.endChar,
  );
  let before = whole;
  for (const place of ordered) {
    while (before.around && !holds(before, { line: place.startLine, character: place.startChar }))
      before = before.around;
    place.around = before;
    if (place.symbol && UNNAMED_MEMBER.test(place.symbol.symbol) && before.kind !== 'file')
      place.name = `${before.name.replace(/\(\)$/, '')}.${place.name.slice(place.name.lastIndexOf('.') + 1)}`;
    before = place;
  }
  return ordered;
}

/** Says of everything around some code that it holds code. */
function markCode(all: readonly Place[]): void {
  for (const one of all) {
    one.holdsCode = true;
    for (let place = one.around; place && !place.holdsCode; place = place.around) place.holdsCode = true;
  }
}

interface KeyedCall extends Pick<Place, 'startLine' | 'startChar' | 'endLine' | 'endChar'> {
  name: string;
  key: string | null;
  /** Code stands in the call. Otherwise it only names something. */
  code: 0 | 1;
}

function keyedCalls(db: ScipDatabase, documentId: number, file: string, whole: Place): Place[] {
  const calls = db.all<KeyedCall>(
    `SELECT name, key, hands = 1 AS code,
            start_line AS startLine, start_char AS startChar, end_line AS endLine, end_char AS endChar
       FROM keyed_calls WHERE document_id = ? ORDER BY id`,
    documentId,
  );
  const naming = calls.filter(({ code }) => !code);
  const running = new Set(naming.length > 0 ? thoseNamingCode(db, documentId, naming) : []);
  return calls.filter((call) => call.code || running.has(call)).map((call) => placeOfCall(call, whole));
}

type Handed = Omit<KeyedCall, 'code'>;

function placeOfCall(
  { name, key, startLine, startChar, endLine, endChar }: Handed,
  { file, documentId, ...rest }: Place,
): Place {
  return {
    ...rest,
    id: `${file}:${startLine + 1}:${startChar + 1}`,
    kind: name.startsWith('@') ? 'decorated' : 'handed',
    name: keyedName(name, key),
    file,
    documentId,
    ...{ startLine, startChar, endLine, endChar },
    around: null,
    symbol: null,
    isFunction: true,
    holdsCode: true,
  };
}

/** What a call hands on, also when that is not known to run. */
export function handedPlace(db: ScipDatabase, documentId: number, file: string, call: Handed): Place {
  const places = placesOf(db, documentId, file);
  const own = placeOfCall(call, places.file);
  const around = places.at({ line: call.startLine, character: call.startChar });
  for (let at: Place | null = around; at; at = at.around) if (at.id === own.id) return at;
  return { ...own, around };
}

/** `app.use('/api', router)` names something that runs, and `translate('greeting', name)` a mere value. */
function thoseNamingCode(db: ScipDatabase, documentId: number, calls: readonly KeyedCall[]): KeyedCall[] {
  const named = occurrencesNear(db, documentId, calls)
    .filter(({ form = 'reference', definition }) => form === 'reference' && !definition)
    .map(({ symbol, startLine: line, startChar: character }) => ({ symbol, line, character }));
  const inside = calls.map((call) => named.filter((use) => holds(call, use)).map(({ symbol }) => symbol));
  const isCode = codeAmong(db, new Set(inside.flat()));
  return calls.filter((_, index) => inside[index]!.some(isCode));
}

const CODE = createPerDbCache<number, boolean>();

/** Whether naming a symbol names something that can run: a function, a class, or a value that calls something to be made. */
function codeAmong(db: ScipDatabase, symbols: ReadonlySet<number>): (symbolId: number) => boolean {
  const unknown = [...symbols].filter((id) => !CODE.has(db, id));
  const rows =
    unknown.length === 0
      ? []
      : db.all<{ id: number; symbol: string; runs: 0 | 1 }>(
          `SELECT g.id, g.symbol, (g.documentation LIKE ? OR EXISTS (
              SELECT 1 FROM defn_enclosing_ranges r WHERE r.symbol_id = g.id AND (r.runs = 2 OR EXISTS (
                SELECT 1 FROM functions f WHERE f.document_id = r.document_id AND f.symbol_id = g.id)))) AS runs
             FROM json_each(?) one JOIN global_symbols g ON g.id = one.value`,
          '```ts\nclass %',
          JSON.stringify(unknown),
        );
  for (const { id, symbol, runs } of rows)
    CODE.get(db, id, () => !isAccessor(symbol) && (symbol.endsWith('().') || runs === 1));
  return (id) => CODE.has(db, id) && CODE.get(db, id, () => false);
}

/** `router.post('/pay')` */
const keyedName = (name: string, key: string | null): string => `${name}(${key === null ? '' : `'${key}'`})`;

/** Whether a position is in a place. */
export const holds = (
  { startLine, startChar, endLine, endChar }: Pick<Place, 'startLine' | 'startChar' | 'endLine' | 'endChar'>,
  { line, character }: Position,
): boolean =>
  (line > startLine || (line === startLine && character >= startChar)) &&
  (line < endLine || (line === endLine && character < endChar));

/** Whether a place is another one or stands in it. */
export function isWithin(inner: Place, outer: Place): boolean {
  for (let place: Place | null = inner; place; place = place.around) if (place.id === outer.id) return true;
  return false;
}
