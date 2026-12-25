/** Files taken apart into the stretches of code that have a name: declarations, and code handed on under a text. */
import { groupBy } from '../domain/group-by.js';
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { loadsFrom } from '../storage/file-imports.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { occurrencesNear } from '../storage/scip-occurrences.js';
import { declarationRanges, INSIDE_SIGNATURE } from './declaration-owner.js';
import { isAccessor, nameInFile, UNNAMED_MEMBER } from './symbol-parser.js';
import { keyedName } from './text-lookup.js';

export interface Position {
  line: number;
  character: number;
}

/** Lines and characters count from zero. */
export interface Place {
  /** The symbol, the path of a file, or for code without either its path and where it starts. */
  id: string;
  /**
   * `handed`: what a call such as `router.post('/pay', …)` hands on, which runs whenever that is.
   * `given`: the code of a function that fills a property, as in `{ perform() { … } }`, which runs when somebody calls that.
   * `decorated`: a declaration below a decorator such as `@Post('/pay')`, once more.
   */
  kind: 'file' | 'declaration' | 'handed' | 'given' | 'decorated';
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
  /** Functions stand in it, as in a class or an object with methods, or something that loads a file. */
  holdsCode: boolean;
  /** A value that something runs to make when its file loads, such as a client, a table or a store. */
  isMade: boolean;
  /** Code that fills a property from inside a function, which runs first and counts as calling all that it calls. */
  isInFunction?: true;
}

/** The named places of one file. */
export class FilePlaces {
  constructor(
    readonly file: Place,
    /** By where they start, outer ones first. */
    readonly inside: readonly Place[],
    private readonly functions: readonly Range[],
    /** Code inside a function that fills a property. It says nothing of its own about that function, which runs first. */
    private readonly givenInside: readonly Place[] = [],
  ) {}

  /** Whether some function stands around a position and within a place. */
  isInFunction = (position: Position, within: Place): boolean =>
    this.functions.some((one) => holds(one, position) && holds(within, startOf(one)));

  /** The code that fills a property and starts at a position. */
  given(position: Position): Place | null {
    const starts = (one: Place): boolean => one.kind === 'given' && isAt(one, position);
    return this.inside.find(starts) ?? this.givenInside.find(starts) ?? null;
  }

  /** The innermost code that fills a property and waits inside a function, around what stands at a position. */
  waitingAt(position: Position): Place | null {
    const isAround = (one: Place): boolean => holds(one, position) && !isAt(one, position);
    return this.givenInside.findLast(isAround) ?? null;
  }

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

  /** Code that runs under a text or fills a property, in the order of the file. */
  get running(): readonly Place[] {
    return [...this.inside.filter(({ kind }) => kind === 'handed' || kind === 'given'), ...this.givenInside].sort(
      (left, right) => left.startLine - right.startLine || left.startChar - right.startChar,
    );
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
      isMade: false,
    };
    const functions = db.all<Position & Range & { id: number | null }>(
      `SELECT symbol_id AS id, start_line AS line, start_char AS character,
              start_line AS startLine, start_char AS startChar, end_line AS endLine, end_char AS endChar
         FROM functions WHERE document_id = ?`,
      documentId,
    );
    const declared = declaredPlaces(db, whole, new Set(functions.map(({ id }) => id)));
    const given = givenCode(db, whole).filter((code) => !declared.some((one) => isAt(one, startOf(code))));
    const waits = (code: Place): boolean =>
      functions.some((one) => holds(one, startOf(code)) && !isAt(one, startOf(code)));
    const inside = nested(whole, [
      ...keyedCalls(db, documentId, file, whole),
      ...given.filter((code) => !waits(code)),
      ...declared,
    ]);
    const outer = new FilePlaces(whole, inside, functions);
    const others = given
      .filter(waits)
      .map((code) => ({ ...code, around: outer.at(startOf(code)), isInFunction: true as const }));
    for (const code of [...inside, ...others])
      if (code.kind === 'given') code.name = nameWithin(code.around!, code.name);
    const places = new FilePlaces(whole, inside, functions, others);
    const loads = loadsFrom(db, [documentId]);
    markCode([...[...functions, ...loads].map((position) => places.at(position)), ...places.running]);
    return places;
  });
}

type Range = Pick<Place, 'startLine' | 'startChar' | 'endLine' | 'endChar'>;

const startOf = ({ startLine, startChar }: Range): Position => ({ line: startLine, character: startChar });
const isAt = ({ startLine, startChar }: Range, { line, character }: Position): boolean =>
  startLine === line && startChar === character;

/** `name` of the calls that stand for `{ 'order.paid': () => … }`. */
export const QUOTED = '{}';

/** Code that fills properties, each named like the first of them, or that is there under a text. */
const givenCode = (db: ScipDatabase, whole: Place): Place[] =>
  db
    .all<Range & { name: string }>(
      `SELECT startLine, startChar, endLine, endChar, coalesce(max(quoted), min(name)) AS name FROM (
         SELECT f.line AS startLine, f.char AS startChar, f.end_line AS endLine, f.end_char AS endChar,
                g.display_name AS name, NULL AS quoted
           FROM fills f JOIN global_symbols g ON g.id = f.base_id WHERE f.document_id = ? AND +f.value_id = 0
         UNION ALL
         SELECT start_line, start_char, end_line, end_char, NULL, '''' || key || '''' FROM keyed_calls
          WHERE document_id = ? AND name = '${QUOTED}'
       ) GROUP BY startLine, startChar`,
      whole.documentId,
      whole.documentId,
    )
    .map((code) => ({
      ...whole,
      ...code,
      id: `${whole.file}:${code.startLine + 1}:${code.startChar + 1}`,
      kind: 'given',
      around: whole,
      isFunction: true,
    }));

/** `table.load` for the `load` of `table`. */
export const nameWithin = ({ kind, name }: Place, own: string): string =>
  kind === 'file' ? own : `${name.replace(/\(\)$/, '')}.${own}`;

const declaredPlaces = (db: ScipDatabase, whole: Place, functions: ReadonlySet<number | null>): Place[] =>
  declarationRanges(db, whole.documentId, whole.file)
    .filter(({ symbol }) => !INSIDE_SIGNATURE.test(symbol))
    .map(({ parent: _, isMade, ...symbol }) => {
      const { startLine, startChar, endLine, endChar } = symbol;
      const isFunction = functions.has(symbol.symbolId);
      return {
        id: symbol.symbol,
        kind: 'declaration',
        name: nameInFile(symbol.symbol),
        file: whole.file,
        documentId: whole.documentId,
        ...{ startLine, startChar, endLine, endChar },
        around: whole,
        symbol,
        isFunction,
        holdsCode: false,
        isMade: isMade === 1 && !isFunction,
      };
    });

/** The last part of a name such as `list.load()` and `on.'order.paid'()`. */
const OWN_NAME = /(?:'[^']*'|"[^"]*"|[^.]*?)(?:\(\))?$/;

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
    if (place.symbol && UNNAMED_MEMBER.test(place.symbol.symbol))
      place.name = nameWithin(before, OWN_NAME.exec(place.name)![0]);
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

interface KeyedCall extends Range {
  name: string;
  key: string | null;
  /** Code stands in the call. Otherwise it only names something. */
  code: 0 | 1;
}

function keyedCalls(db: ScipDatabase, documentId: number, file: string, whole: Place): Place[] {
  const calls = db.all<KeyedCall>(
    `SELECT name, key, hands = 1 AS code,
            start_line AS startLine, start_char AS startChar, end_line AS endLine, end_char AS endChar
       FROM keyed_calls WHERE document_id = ? AND hands IN (1, 2) ORDER BY id`,
    documentId,
  );
  const naming = calls.filter(({ code }) => !code);
  const running = new Set(naming.length > 0 ? thoseNamingCode(db, documentId, naming) : []);
  return calls.filter((call) => call.code || running.has(call)).map((call) => placeOfCall(call, whole));
}

type Handed = Omit<KeyedCall, 'code'>;

/** `name` of what shows something under a path: `{ path: '/pay', component: Pay }` and `<Route path="/pay" element={<Pay />}>`. */
export const PAGE = 'page';
/** Whether a place is one of those. A page inside of another one has a path of its own, and does not show with it. */
export const isPageCode = ({ kind, name }: Place): boolean => kind === 'handed' && name.startsWith(`${PAGE}(`);

function placeOfCall(
  { name, key, startLine, startChar, endLine, endChar }: Handed,
  { file, documentId, ...rest }: Place,
): Place {
  return {
    ...rest,
    id: `${file}:${startLine + 1}:${startChar + 1}`,
    kind: name.startsWith('@') ? 'decorated' : 'handed',
    name: keyedName(name, key ?? ''),
    file,
    documentId,
    ...{ startLine, startChar, endLine, endChar },
    around: null,
    symbol: null,
    isFunction: true,
    holdsCode: true,
  };
}

/** What a call hands on, also when that is not known to run. For a decorator that is the declaration below it. */
export function handedPlace(db: ScipDatabase, documentId: number, file: string, call: Handed): Place {
  const places = placesOf(db, documentId, file);
  const own = placeOfCall(call, places.file);
  const around = places.at(startOf(own));
  if (own.kind === 'decorated' && around.kind === 'declaration' && isAt(around, startOf(own))) return around;
  for (let at: Place | null = around; at; at = at.around) if (at.id === own.id) return at;
  return { ...own, around };
}

/** `app.use('/api', router)` names something that runs, and `translate('greeting', name)` a mere value. */
function thoseNamingCode(db: ScipDatabase, documentId: number, calls: readonly KeyedCall[]): KeyedCall[] {
  const named = groupBy(
    occurrencesNear(db, documentId, calls)
      .filter(({ definition }) => !definition)
      .map(({ symbol, form = 'reference', startLine: line, startChar: character }) => ({
        symbol,
        form,
        line,
        character,
      })),
    ({ line }) => line,
  );
  // `element={<Pay />}` names what shows, though that looks like a call.
  const isNamed = (call: KeyedCall, form: string): boolean => form === 'reference' || call.name === PAGE;
  const inside = calls.map((call) => {
    const lines = Array.from({ length: call.endLine - call.startLine + 1 }, (_, at) => call.startLine + at);
    const uses = lines.flatMap((line) => named.get(line) ?? []);
    return uses.filter((use) => isNamed(call, use.form) && holds(call, use)).map(({ symbol }) => symbol);
  });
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

/** Whether a position is in a place. */
export const holds = ({ startLine, startChar, endLine, endChar }: Range, { line, character }: Position): boolean =>
  (line > startLine || (line === startLine && character >= startChar)) &&
  (line < endLine || (line === endLine && character < endChar));

/** Whether a place is another one or stands in it. */
export function isWithin(inner: Place, outer: Place): boolean {
  for (let place: Place | null = inner; place; place = place.around) if (place.id === outer.id) return true;
  return false;
}
