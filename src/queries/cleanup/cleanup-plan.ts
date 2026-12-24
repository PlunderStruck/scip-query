/**
 * Everything that can go at once: unused files and declarations, and what only
 * they needed. Removing a declaration can leave another one without a use, so
 * this follows the uses inside removed code until nothing new falls out.
 */
import { groupBy } from '../../domain/group-by.js';
import type { ScipDatabase } from '../../storage/db.js';
import { fileOccurrences } from '../../storage/scip-occurrences.js';
import { symbolPlaces, type SymbolPlace } from '../../symbols/references/symbol-references.js';
import { unusedByReference } from './unused-by-reference.js';
import { ProjectUse, type SourceRange, type UnusedDeclaration } from './unused.js';

export interface PlannedFile {
  file: string;
  loc: number;
  /** Removed files and declarations that are the only ones to use it. Empty when nothing does. */
  usedBy: string[];
}

export interface PlannedDeclaration extends UnusedDeclaration {
  usedBy: string[];
}

export interface CleanupPlan {
  files: PlannedFile[];
  /** Outside those files, by file and line. */
  declarations: PlannedDeclaration[];
  loc: number;
}

type Removable = UnusedDeclaration & { ranges: readonly SourceRange[] };

/** `scope` limits what the plan starts from. What only that needed goes with it, wherever it is. */
export function cleanupPlan(db: ScipDatabase, { scope = '' }: { scope?: string } = {}): CleanupPlan {
  const folder = scope.replace(/^\.\/|\/$/g, '');
  const inScope = ({ file }: { file: string }) => folder === '' || `/${file}`.includes(`/${folder}`);
  const project = new ProjectUse(db);
  const unused = project.unused();
  const removal = new Removal(db, project);

  removal.addFiles(
    settled(
      unused.files.filter((file) => inScope({ file })),
      (files) => {
        const going = new Set(files);
        return (file) => project.importersOf(file).every((importer) => going.has(importer));
      },
    ),
  );
  const declarations: Removable[] = [
    ...unused.declarations,
    ...unusedByReference(db).map((one) => ({ ...one, ranges: [wholeLines(one)] })),
  ].filter(inScope);
  const places = symbolPlaces(db, declarations);
  removal.addDeclarations(
    settled(declarations, (all) => {
      const trial = removal.with(all);
      return ({ symbolId }) => places.get(symbolId)!.every((place) => trial.covers(place));
    }),
    places,
  );
  while (removal.follow());
  return removal.plan();
}

const wholeLines = ({ startLine, endLine }: UnusedDeclaration): SourceRange => ({
  startLine,
  startChar: 0,
  endLine: endLine + 1,
  endChar: 0,
});

/** The largest part of a list whose members can all go together. */
function settled<T>(list: readonly T[], together: (all: readonly T[]) => (one: T) => boolean): readonly T[] {
  const rest = list.filter(together(list));
  return rest.length === list.length ? rest : settled(rest, together);
}

/** Uses that need the symbol. An import or export list goes along with what it names. */
const isNeed = ({ form }: SymbolPlace): boolean => form !== 'import' && form !== 'export' && form !== 'qualifier';

class Removal {
  readonly #files = new Map<string, string[]>();
  readonly #declarations = new Map<number, Removable & { usedBy: string[] }>();
  readonly #ranges = new Map<string, Array<SourceRange & { name: string }>>();
  /** Symbols removed code uses that something else may still need. */
  readonly #waiting = new Set<number>();
  /** What was removed since the last look at what it uses. */
  #fresh: { files: string[]; declarations: Removable[] } = { files: [], declarations: [] };

  constructor(
    private readonly db: ScipDatabase,
    private readonly project: ProjectUse,
  ) {}

  addFiles(files: readonly string[]): void {
    for (const file of files) this.#files.set(file, this.project.importersOf(file));
    this.#fresh.files.push(...files);
  }

  addDeclarations(declarations: readonly Removable[], places: ReadonlyMap<number, readonly SymbolPlace[]>): void {
    for (const one of declarations) this.#mark(one);
    for (const one of declarations)
      this.#declarations.set(one.symbolId, { ...one, usedBy: this.#users(one, places.get(one.symbolId)!) });
    this.#fresh.declarations.push(...declarations);
  }

  /** This removal and some more declarations, to ask what it would cover. */
  with(declarations: readonly Removable[]): Removal {
    const trial = new Removal(this.db, this.project);
    for (const [file, users] of this.#files) trial.#files.set(file, users);
    for (const one of declarations) trial.#mark(one);
    return trial;
  }

  #mark({ file, ranges, name }: Removable): void {
    const known = this.#ranges.get(file);
    const named = ranges.map((range) => ({ ...range, name }));
    if (known) known.push(...named);
    else this.#ranges.set(file, named);
  }

  covers(place: SymbolPlace): boolean {
    return !isNeed(place) || this.#files.has(place.file) || this.#around(place) !== undefined;
  }

  #around({ file, line, char }: Omit<SymbolPlace, 'form'>) {
    return this.#ranges.get(file)?.find((range) => contains(range, line, char));
  }

  #users({ name, ranges, file }: Removable, places: readonly SymbolPlace[]): string[] {
    const users = places
      .filter(
        (place) =>
          isNeed(place) && !(place.file === file && ranges.some((range) => contains(range, place.line, place.char))),
      )
      .map((place) => (this.#files.has(place.file) ? place.file : this.#around(place)!.name));
    return [...new Set(users)].filter((user) => user !== name);
  }

  /** Removes what only the last removals needed. False when there is nothing more. */
  follow(): boolean {
    const { files, declarations } = this.#fresh;
    this.#fresh = { files: [], declarations: [] };
    for (const id of this.#usedIn(files, declarations)) if (!this.#declarations.has(id)) this.#waiting.add(id);

    const free = this.project
      .removable(this.#withoutOutsideUse([...this.#waiting]))
      .filter((one) => !this.#isRemoved(one));
    const places = symbolPlaces(this.db, free);
    const next = free.filter((one) =>
      places
        .get(one.symbolId)!
        .every(
          (place) =>
            this.covers(place) ||
            (place.file === one.file && one.ranges.some((range) => contains(range, place.line, place.char))),
        ),
    );
    this.addDeclarations(next, places);
    for (const { symbolId } of next) this.#waiting.delete(symbolId);

    const removed = new Set(this.#declarations.keys());
    const emptied = [...new Set(next.map(({ file }) => file))].filter((file) =>
      this.project.isEmptiedBy(file, removed),
    );
    for (const file of emptied) {
      const inside = [...this.#declarations.values()].filter((one) => one.file === file);
      const names = new Set(inside.map(({ name }) => name));
      this.#files.set(
        file,
        [...new Set(inside.flatMap(({ usedBy }) => usedBy))].filter((name) => !names.has(name)).sort(),
      );
    }
    return next.length > 0;
  }

  #isRemoved({ file, ranges }: Removable): boolean {
    return (
      this.#files.has(file) ||
      ranges.every(({ startLine, startChar }) => this.#around({ file, line: startLine, char: startChar }))
    );
  }

  /** Symbols code in removed files and declarations mentions. */
  #usedIn(files: readonly string[], declarations: readonly Removable[]): number[] {
    const symbols = new Set<string>();
    const collect = (file: string, inside: (line: number, char: number) => boolean): void => {
      for (const { symbol, startLine, startChar, definition } of fileOccurrences(this.db, file) ?? [])
        if (!definition && !symbol.startsWith('local ') && inside(startLine, startChar)) symbols.add(symbol);
    };
    for (const file of files) collect(file, () => true);
    for (const [file, own] of groupBy(declarations, ({ file }) => file)) {
      const ranges = own.flatMap((one) => one.ranges);
      collect(file, (line, char) => ranges.some((range) => contains(range, line, char)));
    }
    // `new Store()` names the constructor.
    const names = [...symbols].flatMap((symbol) => [symbol, symbol.replace(/(?<=#)`<constructor>`\(\)\.$/, '')]);
    return this.db
      .all<{
        id: number;
      }>('SELECT g.id FROM json_each(?) name JOIN global_symbols g ON g.symbol = name.value', JSON.stringify(names))
      .map(({ id }) => id);
  }

  /** Leaves out symbols that a file untouched by the removal needs. */
  #withoutOutsideUse(ids: readonly number[]): number[] {
    return this.db
      .all<{ id: number }>(
        `WITH touched(id) AS MATERIALIZED (
           SELECT d.id FROM json_each(?) file JOIN documents d ON d.relative_path = file.value)
         SELECT wanted.value AS id FROM json_each(?) wanted
          WHERE NOT EXISTS (
            SELECT 1 FROM mentions m JOIN chunks c ON c.id = m.chunk_id
             WHERE m.symbol_id = wanted.value AND m.role = 0 AND c.document_id NOT IN touched
               AND c.document_id NOT IN (SELECT r.document_id FROM defn_enclosing_ranges r WHERE r.symbol_id = wanted.value))`,
        JSON.stringify([...this.#files.keys(), ...this.#ranges.keys()]),
        JSON.stringify(ids),
      )
      .map(({ id }) => id);
  }

  plan(): CleanupPlan {
    const files = [...this.#files]
      .map(([file, usedBy]) => ({ file, loc: this.project.describe(file).loc, usedBy }))
      .sort((left, right) => compare(left.file, right.file));
    const declarations = [...this.#declarations.values()]
      .filter(({ file }) => !this.#files.has(file))
      .filter((one) => !this.#isPart(one))
      .map(({ file, startLine, endLine, loc, symbol, symbolId, name, exported, usedBy }) => ({
        file,
        startLine,
        endLine,
        loc,
        symbol,
        symbolId,
        name,
        exported,
        usedBy,
      }))
      .sort((left, right) => compare(left.file, right.file) || left.startLine - right.startLine);
    return { files, declarations, loc: [...files, ...declarations].reduce((sum, { loc }) => sum + loc, 0) };
  }

  /** Whether it lies inside another removed declaration, as a method does in its class. */
  #isPart({ file, symbol, ranges }: Removable): boolean {
    const [first] = ranges;
    return [...this.#declarations.values()].some(
      (other) =>
        other.file === file &&
        other.symbol !== symbol &&
        symbol.startsWith(other.symbol) &&
        other.ranges.some((range) => contains(range, first!.startLine, first!.startChar)),
    );
  }
}

const contains = ({ startLine, startChar, endLine, endChar }: SourceRange, line: number, char: number): boolean =>
  (line > startLine || (line === startLine && char >= startChar)) &&
  (line < endLine || (line === endLine && char < endChar));

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
