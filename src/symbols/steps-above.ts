/** What goes on to a place in the code. */
import { classifyFile } from '../domain/file-kind.js';
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { dispatchDeclarations } from './dispatch-declarations.js';
import { placeOfSymbol } from './place-contents.js';
import { isWithin, placesOf, type Place } from './places.js';
import { StepList, type Steps } from './steps.js';
import { UNNAMED_MEMBER } from './symbol-parser.js';
import { isInvocation, symbolReferences, type SymbolReference } from './symbol-references.js';

/** A use of a symbol that stands for a place. */
interface Use extends SymbolReference {
  symbol: SymbolMatch;
  /** False for a call that names the member of an interface or a base class. */
  certain: boolean;
}

interface Users {
  uses: Use[];
  /** Members of interfaces and base classes that are steps of their own, because many call them. */
  through: SymbolMatch[];
}

/** With more calls than this of a member of an interface, listing them for each class behind it says little of any of them. */
const FEW = 20;

interface StepsAboveOptions {
  /** Also counts uses of everything declared in a place that is no function, such as the methods of a class. */
  whole?: boolean;
  /** Whose members are steps of their own, however few call them. */
  apart?: Place;
}

/** Who calls, hands on or reads places. */
export function stepsAbove(
  db: ScipDatabase,
  places: readonly Place[],
  { whole = false, apart }: StepsAboveOptions = {},
): Map<string, Steps> {
  const uses = usesOf(
    db,
    new Map(places.map((place) => [place.id, symbolsOf(db, place, whole)])),
    new Set(apart && symbolsOf(db, apart, true).map(({ symbolId }) => symbolId)),
  );
  const above = new Above(
    db,
    [...uses.values()].flatMap((one) => one.uses),
  );
  return new Map(places.map((place) => [place.id, above.of(place, uses.get(place.id)!)]));
}

/** The symbols whose uses are uses of a place. */
function symbolsOf(db: ScipDatabase, place: Place, whole: boolean): SymbolMatch[] {
  if (!whole || place.isFunction) return place.symbol ? [place.symbol] : [];
  const inside = placesOf(db, place.documentId, place.file).inside.filter((one) => one.symbol && isWithin(one, place));
  return [...(place.symbol ? [place.symbol] : []), ...inside.map(({ symbol }) => symbol!)];
}

function usesOf(
  db: ScipDatabase,
  symbols: ReadonlyMap<string, readonly SymbolMatch[]>,
  apart: ReadonlySet<number>,
): Map<string, Users> {
  const all = once([...symbols.values()].flat());
  const references = symbolReferences(db, all);
  const declarations = dispatchDeclarations(db, all);
  const bases = once([...declarations.values()].flat());
  const calls = new Map(
    [...symbolReferences(db, bases)].map(([id, uses]) => [id, uses.filter(({ form }) => isInvocation(form))]),
  );
  const open = bases.filter(({ symbolId }) => apart.has(symbolId) || calls.get(symbolId)!.length > FEW);
  const aboveOpen = dispatchDeclarations(db, open);
  const isOpen = new Set(open.map(({ symbolId }) => symbolId));
  const usersOf = (symbol: SymbolMatch): Users => {
    const own = references.get(symbol.symbolId)!.map((use) => ({ ...use, symbol, certain: true }));
    const above = declarations.get(symbol.symbolId)!;
    const through = above.filter(({ symbolId }) => isOpen.has(symbolId));
    // What leads to one of them leads on from there.
    const further = new Set(through.flatMap(({ symbolId }) => aboveOpen.get(symbolId)!.map((one) => one.symbolId)));
    const others = above.filter(({ symbolId }) => !isOpen.has(symbolId) && !further.has(symbolId));
    return {
      uses: [
        ...own,
        ...others.flatMap(({ symbolId }) => calls.get(symbolId)!.map((use) => ({ ...use, symbol, certain: false }))),
      ],
      through: through.filter(({ symbolId }) => !further.has(symbolId)),
    };
  };
  return new Map(
    [...symbols].map(([id, own]) => {
      const users = own.map(usersOf);
      return [id, { uses: users.flatMap(({ uses }) => uses), through: users.flatMap(({ through }) => through) }];
    }),
  );
}

const once = (symbols: readonly SymbolMatch[]): SymbolMatch[] => [
  ...new Map(symbols.map((one) => [one.symbolId, one])).values(),
];

const isTest = (file: string): boolean => classifyFile(file) === 'test';

class Above {
  readonly #known: ReturnType<typeof knownBy>;
  readonly #classes: ReadonlySet<number>;

  constructor(
    private readonly db: ScipDatabase,
    uses: readonly Use[],
  ) {
    this.#known = knownBy(
      db,
      uses.map((use) => this.#placeAt(use)),
    );
    this.#classes = classesAmong(
      db,
      uses.map(({ symbol }) => symbol),
    );
  }

  of(target: Place, { uses, through }: Users): Steps {
    const steps = new StepList();
    let tests = 0;
    this.#addAround(steps, target);
    for (const base of through) {
      const site = { file: base.relativePath, line: base.startLine };
      steps.add({ to: placeOfSymbol(this.db, base), relationship: 'base', site });
    }
    for (const use of uses) {
      const user = this.#userOf(use, target);
      if (!user) continue;
      if (isTest(use.file) && !isTest(target.file)) {
        tests += 1;
        continue;
      }
      const relationship = !isInvocation(use.form) ? 'use' : use.certain ? 'call' : 'possible-call';
      steps.add({ to: user.place, relationship, site: { file: use.file, line: use.line }, within: user.within });
    }
    return { steps: steps.all, packages: [], values: [], tests };
  }

  /** What is handed to a call leads on from where that call is. */
  #addAround(steps: StepList, { kind, around, file, startLine }: Place): void {
    if (kind !== 'handed' || !around) return;
    const { place, within } = this.#known(around);
    if (place.kind !== 'file') steps.add({ to: place, relationship: 'part', site: { file, line: startLine }, within });
  }

  #placeAt({ documentId, file, line, character }: Use): Place {
    return placesOf(this.db, documentId, file).at({ line, character });
  }

  /** The place that uses the target here, or null when nothing runs because of it. */
  #userOf(use: Use, target: Place): KnownPlace | null {
    const at = this.#placeAt(use);
    if (isWithin(at, target)) return null;
    const user = this.#known(at);
    const { place } = user;
    if (isWithin(place, target) || (place.kind === 'declaration' && place.id === target.id)) return null;
    return isInvocation(use.form) || this.#isReadBy(use, target, place) ? user : null;
  }

  #isReadBy({ form, symbol }: Use, target: Place, place: Place): boolean {
    if (form !== 'reference' && form !== 'key') return false;
    if (symbol.symbol.endsWith('#')) {
      if (this.#classes.has(symbol.symbolId)) return false;
    }
    // A type that names a value runs nothing.
    else if (place.symbol?.symbol.endsWith('#')) return false;
    // The code that makes a value is no user of it.
    return target.isFunction || place.kind !== 'file' || place.file !== target.file;
  }
}

interface KnownPlace {
  place: Place;
  /** Calls that hand it on. */
  within: string[];
}

/**
 * The place that people know some code by, with the calls that hand it on. `{ setup() { … } }` belongs to what the
 * object is given to, unless something uses `setup` by its name.
 */
function knownBy(db: ScipDatabase, all: readonly Place[]): (place: Place) => KnownPlace {
  const unnamed = new Map<string, SymbolMatch>();
  for (const one of all)
    for (let place: Place | null = one; place; place = place.around)
      if (place.symbol && UNNAMED_MEMBER.test(place.id)) unnamed.set(place.id, place.symbol);
  const used = new Set(
    db
      .all<{ id: number }>(
        `SELECT one.value AS id FROM json_each(?) one
          WHERE EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = one.value AND m.role = 0)`,
        JSON.stringify([...unnamed.values()].map(({ symbolId }) => symbolId)),
      )
      .map(({ id }) => id),
  );
  const isKnown = ({ kind, id, symbol }: Place): boolean =>
    kind === 'declaration' && (!unnamed.has(id) || used.has(symbol!.symbolId));
  return (from) => {
    const handed: Place[] = [];
    let place = from;
    for (; place.around && !isKnown(place); place = place.around) if (place.kind === 'handed') handed.unshift(place);
    // Outside any declaration, what is handed on is all there is to name.
    if (place.kind === 'file') {
      const innermost = handed.pop();
      return { place: innermost ?? place, within: handed.map(({ name }) => name) };
    }
    const decorators: string[] = [];
    for (let at = place.around; at?.kind === 'decorated'; at = at.around) decorators.unshift(at.name);
    return { place, within: [...decorators, ...handed.map(({ name }) => name)] };
  };
}

function classesAmong(db: ScipDatabase, symbols: readonly SymbolMatch[]): Set<number> {
  const types = new Set(symbols.filter(({ symbol }) => symbol.endsWith('#')).map(({ symbolId }) => symbolId));
  return new Set(
    db
      .all<{
        id: number;
      }>(
        `SELECT id FROM global_symbols WHERE id IN (SELECT value FROM json_each(?)) AND documentation LIKE ?`,
        JSON.stringify([...types]),
        '```ts\nclass %',
      )
      .map(({ id }) => id),
  );
}
