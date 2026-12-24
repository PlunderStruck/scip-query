/** What goes on to a place in the code. */
import { classifyFile } from '../domain/file-kind.js';
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import { dispatchDeclarations } from './dispatch-declarations.js';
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

/**
 * Who calls, hands on or reads places. `whole` also counts uses of everything declared in a place that is no function,
 * such as the methods of a class.
 */
export function stepsAbove(db: ScipDatabase, places: readonly Place[], { whole = false } = {}): Map<string, Steps> {
  const uses = usesOf(db, new Map(places.map((place) => [place.id, symbolsOf(db, place, whole)])));
  const above = new Above(db, [...uses.values()].flat());
  return new Map(places.map((place) => [place.id, above.of(place, uses.get(place.id)!)]));
}

/** The symbols whose uses are uses of a place. */
function symbolsOf(db: ScipDatabase, place: Place, whole: boolean): SymbolMatch[] {
  if (!whole || place.isFunction) return place.symbol ? [place.symbol] : [];
  const inside = placesOf(db, place.documentId, place.file).inside.filter((one) => one.symbol && isWithin(one, place));
  return [...(place.symbol ? [place.symbol] : []), ...inside.map(({ symbol }) => symbol!)];
}

function usesOf(db: ScipDatabase, symbols: ReadonlyMap<string, readonly SymbolMatch[]>): Map<string, Use[]> {
  const all = once([...symbols.values()].flat());
  const references = symbolReferences(db, all);
  const declarations = dispatchDeclarations(db, all);
  const throughOthers = symbolReferences(db, once([...declarations.values()].flat()));
  const using = (symbol: SymbolMatch): Use[] => [
    ...references.get(symbol.symbolId)!.map((use) => ({ ...use, symbol, certain: true })),
    ...declarations
      .get(symbol.symbolId)!
      .flatMap(({ symbolId }) => throughOthers.get(symbolId)!)
      .filter(({ form }) => isInvocation(form))
      .map((use) => ({ ...use, symbol, certain: false })),
  ];
  return new Map([...symbols].map(([id, own]) => [id, own.flatMap(using)]));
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

  of(target: Place, uses: readonly Use[]): Steps {
    const steps = new StepList();
    let tests = 0;
    if (target.kind === 'handed' && target.around) {
      const { place, within } = this.#known(target.around);
      const site = { file: target.file, line: target.startLine };
      if (place.kind !== 'file') steps.add({ to: place, relationship: 'part', site, within });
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
