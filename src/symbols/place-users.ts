/** Who may run places: uses of their names, and calls of what they stand for in interfaces, base classes and properties. */
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { calledAs, filledBy, hasManyBehind, type RelatedSymbols } from './dispatch-declarations.js';
import { isWithin, placesOf, type Place } from './places.js';
import { isKey } from './symbol-parser.js';
import { isInvocation, relayedCalls, symbolReferences, type SymbolReference } from './symbol-references.js';

/** A use of a symbol that stands for a place. */
export interface Use extends SymbolReference {
  symbol: SymbolMatch;
  /** False for a call that names the member of an interface or a base class, or a property that others fill as well. */
  certain: boolean;
  /** So much fills the property called here that what leads to the call says little of this. */
  shared: boolean;
  /** So many classes declare the member called here that it may run any of those. */
  isOneOfMany: boolean;
}

/** Where a function is put into a property. */
export type Site = Pick<SymbolReference, 'documentId' | 'file' | 'line' | 'character'>;

export interface Users {
  uses: Use[];
  /** Members of interfaces and base classes, and properties, that are steps of their own, because many call them. */
  through: SymbolMatch[];
  /** Where the place is put into a property, or what that held is passed on. Nothing when that also gets it from another one. */
  putInto: (property: SymbolMatch) => readonly Site[];
}

export interface UsersOptions {
  /** Also counts uses of everything declared in a place that is no function, such as the methods of a class. */
  whole?: boolean;
  /**
   * Where ways are looked for from. Its members are steps of their own, however few call them, and so is code that fills a
   * property from inside a function, as in `return { load: () => read() }`. Otherwise only that function is, which runs first.
   */
  goal?: Place;
}

/** With more calls than this of a member of an interface, listing them for each class behind it says little of any of them. */
const FEW = 20;
/** Functions that fill a property before a call of it says little of any of them. */
const FEW_FILLS = 3;

export function usersOf(
  db: ScipDatabase,
  places: readonly Place[],
  { whole = false, goal }: UsersOptions = {},
): Map<string, Users> {
  const targets = places.map((place) => targetOf(db, place, whole));
  const users = new PlaceUsers(db, targets, new Set(goal && idsOf(targetOf(db, goal, true).symbols)));
  return new Map(targets.map((target) => [target.id, users.of(target)]));
}

/** What a place is used by: its symbols, and code that only fills properties. */
interface Target {
  id: string;
  symbols: SymbolMatch[];
  code: Place[];
}

function targetOf(db: ScipDatabase, place: Place, whole: boolean): Target {
  const { id, symbol, isFunction, documentId, file } = place;
  const inside =
    whole && !isFunction
      ? placesOf(db, documentId, file).inside.filter((one) => one.id !== id && isWithin(one, place))
      : [];
  return {
    id,
    symbols: [...(symbol ? [symbol] : []), ...inside.flatMap((one) => one.symbol ?? [])],
    code: [place, ...inside].filter(({ kind }) => kind === 'given'),
  };
}

interface Put extends Site {
  value: number;
}

class PlaceUsers {
  /** The properties that code fills. */
  readonly #filled: ReadonlyMap<string, readonly SymbolMatch[]>;
  /** What symbols and those properties stand for. */
  readonly #above: RelatedSymbols;
  readonly #uses: ReadonlyMap<number, readonly SymbolReference[]>;
  /** Of what they stand for, what is a step of its own, with what that stands for in turn. */
  readonly #open: RelatedSymbols;
  /** How many functions and other properties are put into each property. */
  readonly #fills: ReadonlyMap<number, number>;
  readonly #puts: ReadonlyMap<number, readonly Put[]>;
  /** The properties each of them is put into. */
  readonly #into = new Map<number, Set<number>>();

  constructor(
    private readonly db: ScipDatabase,
    targets: readonly Target[],
    apart: ReadonlySet<number>,
  ) {
    const code = targets.flatMap((target) => target.code);
    this.#filled = new Map(code.map((one) => [one.id, filledBy(db, one)]));
    const symbols = once(targets.flatMap((target) => target.symbols));
    const properties = once([...this.#filled.values()].flat());
    this.#above = calledAs(db, once([...symbols, ...properties]));
    const bases = once([...this.#above.values(), properties].flat());
    const all = once([...symbols, ...bases]);
    this.#uses = allUses(db, all);
    this.#open = calledAs(
      db,
      bases.filter(({ symbolId }) => apart.has(symbolId) || this.#callsOf(symbolId).length > FEW),
    );
    this.#fills = fillsOf(db, bases);
    this.#puts = putsOf(db, all);
    for (const [property, puts] of this.#puts)
      for (const { value } of puts) this.#into.set(value, (this.#into.get(value) ?? new Set()).add(property));
  }

  of({ symbols, code }: Target): Users {
    const properties = once(code.flatMap(({ id }) => this.#filled.get(id)!));
    const behind = [
      ...symbols.map((symbol) => this.#calledBy(this.#standingFor(symbol), this.#into.get(symbol.symbolId))),
      this.#calledBy(once(properties.flatMap((one) => [one, ...this.#standingFor(one)])), new Set(idsOf(properties))),
    ];
    const own = symbols.flatMap((symbol) =>
      this.#uses.get(symbol.symbolId)!.map((use) => ({
        ...use,
        ...{ symbol, certain: true, shared: false, isOneOfMany: false },
      })),
    );
    return {
      uses: [...own, ...behind.flatMap(({ uses }) => uses)],
      through: once(behind.flatMap(({ through }) => through)),
      putInto: this.#putsOf(symbols, code, properties),
    };
  }

  #standingFor = ({ symbolId }: SymbolMatch): readonly SymbolMatch[] => this.#above.get(symbolId)!;

  /** Calls that may run something else than the symbol itself, as `super.save()` never does. */
  #callsOf = (symbolId: number): SymbolReference[] =>
    this.#uses.get(symbolId)!.filter(({ form }) => isInvocation(form) && form !== 'super-call');

  /** Calls of what a place stands for, `direct` without another property in between. */
  #calledBy(bases: readonly SymbolMatch[], direct: ReadonlySet<number> = new Set()): Pick<Users, 'uses' | 'through'> {
    const through = bases.filter(({ symbolId }) => this.#open.has(symbolId));
    // What leads to one of them leads on from there.
    const further = new Set(through.flatMap(({ symbolId }) => idsOf(this.#open.get(symbolId)!)));
    const uses = bases
      .filter(({ symbolId }) => !this.#open.has(symbolId) && !further.has(symbolId))
      .flatMap((symbol) => {
        const fills = this.#fills.get(symbol.symbolId) ?? 0;
        const isOnly = fills === 1 && direct.has(symbol.symbolId);
        const calls = this.#callsOf(symbol.symbolId);
        const how = {
          symbol,
          certain: isKey(symbol.symbol) && isOnly,
          shared: fills > FEW_FILLS,
          isOneOfMany: calls.length > 0 && hasManyBehind(this.db, symbol),
        };
        return calls.map((use) => ({ ...use, ...how }));
      });
    return { uses, through: through.filter(({ symbolId }) => !further.has(symbolId)) };
  }

  #putsOf(symbols: readonly SymbolMatch[], code: readonly Place[], properties: readonly SymbolMatch[]) {
    const all = [...symbols, ...properties];
    const known = new Set([...idsOf(all), ...idsOf(all.flatMap(this.#standingFor))]);
    // The key of an object is where the code stands.
    const itself = new Set(idsOf([...symbols, ...properties.filter(({ symbol }) => isKey(symbol))]));
    return ({ symbolId }: SymbolMatch): readonly Site[] => {
      const puts = (this.#puts.get(symbolId) ?? []).filter(({ value }) => known.has(value));
      if (puts.some(({ value }) => value !== symbolId && !itself.has(value))) return [];
      const direct = code.filter(({ id }) => this.#filled.get(id)!.some((property) => property.symbolId === symbolId));
      return [...puts, ...direct.map((one) => ({ ...one, line: one.startLine, character: one.startChar }))];
    };
  }
}

/** Every use of each symbol, and calls of variables that hold what it held. */
function allUses(db: ScipDatabase, symbols: readonly SymbolMatch[]): Map<number, readonly SymbolReference[]> {
  const relayed = relayedCalls(db, symbols);
  return new Map([...symbolReferences(db, symbols)].map(([id, uses]) => [id, [...uses, ...(relayed.get(id) ?? [])]]));
}

/** Where symbols are put into each property. */
function putsOf(db: ScipDatabase, values: readonly SymbolMatch[]): Map<number, Put[]> {
  const rows = db.all<Put & { property: number }>(
    `SELECT f.value_id AS value, f.base_id AS property, f.document_id AS documentId, d.relative_path AS file, f.line,
            f.char AS character
       FROM fills f JOIN documents d ON d.id = f.document_id WHERE f.value_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(idsOf(values)),
  );
  const result = new Map<number, Put[]>();
  for (const row of rows) result.set(row.property, [...(result.get(row.property) ?? []), row]);
  return result;
}

const fillsOf = (db: ScipDatabase, properties: readonly SymbolMatch[]): Map<number, number> =>
  new Map(
    db
      .all<{ id: number; fills: number }>(
        `SELECT base_id AS id, count(DISTINCT CASE value_id WHEN 0 THEN document_id || ':' || line || ':' || char ELSE value_id END) AS fills
           FROM fills WHERE base_id IN (SELECT value FROM json_each(?)) AND value_id <> base_id GROUP BY base_id`,
        JSON.stringify(idsOf(properties)),
      )
      .map(({ id, fills }) => [id, fills]),
  );

const idsOf = (symbols: readonly SymbolMatch[]): number[] => symbols.map(({ symbolId }) => symbolId);

const once = (symbols: readonly SymbolMatch[]): SymbolMatch[] => [
  ...new Map(symbols.map((one) => [one.symbolId, one])).values(),
];
