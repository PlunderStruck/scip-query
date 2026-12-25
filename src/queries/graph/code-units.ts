/** Files that import each other, taken apart into the code that could stand in another file. */
import type { ScipDatabase } from '../../storage/db.js';
import type { FileImport } from '../../storage/file-imports.js';
import { isGenerated } from '../../analysis/generated.js';
import { moduleDeclarations, type ModuleDeclaration } from '../../analysis/module-declarations.js';
import { moduleUses, type Brought, type RunningUse } from '../../analysis/module-uses.js';
import { packageOf } from '../../symbols/symbol-lookup.js';
import { nameInFile } from '../../symbols/symbol-parser.js';
import { eagerImports } from './cycles.js';
import { joined, type UnitEdge } from './joined-units.js';

/**
 * A declaration at the top of a file, or a static member of a class there. What else runs when the file loads is one
 * unit as well, which cannot move. A variable is one with the code that changes it.
 */
export interface SourceUnit {
  file: number;
  parts: UnitPart[];
  /** Code that has to stay where it is, as all that a tool writes. */
  stays: boolean;
  /** The unit of the class that a static member is of. */
  within: number | null;
}

/** A declaration with its lines, zero-based and both ends included. */
export interface UnitPart {
  name: string;
  startLine: number;
  endLine: number;
}

/** Where a unit first uses a part of another one. */
export interface PartUse {
  line: number;
  /** Null for a file that it only has to load. */
  part: UnitPart | null;
}

/** An import of something that another file declares than the one it names. */
export interface Detour {
  from: string;
  /** Zero-based. */
  line: number;
  through: string;
  /**
   * The files that declare what it brings, or packages. Empty when that is only types, which need no import when the
   * code runs.
   */
  to: string[];
}

export interface CodeUnits {
  units: SourceUnit[];
  /** For each unit those it needs when it runs. */
  needs: Map<number, PartUse[]>[];
  detours: Detour[];
}

/** A declaration with the unit it belongs to. Types have none. */
interface Stretch extends ModuleDeclaration {
  unit: number | null;
}

/** One file of a circle. */
interface FileParts {
  path: string;
  symbol: string;
  /** The unit of what runs when it loads. */
  loading: number;
  stretches: Stretch[];
  exported: number[];
}

export function codeUnits(db: ScipDatabase, files: readonly string[], imports: readonly FileImport[]): CodeUnits {
  const builder = new UnitBuilder(db, files);
  const eager = eagerImports(imports);
  return builder.build(files.map((file) => eager.filter((one) => one.file === file)));
}

class UnitBuilder {
  readonly #units: SourceUnit[] = [];
  readonly #needs: Map<number, PartUse[]>[] = [];
  readonly #detours: Detour[] = [];
  readonly #files: FileParts[];
  /** Units by the symbols of what they declare. */
  readonly #bySymbol = new Map<string, number>();
  /** The same for namespaces, whose members count as the whole. */
  readonly #spaces: [symbol: string, unit: number][] = [];
  readonly #variables = new Set<number>();
  /** Units that cannot part. */
  readonly #ties: UnitEdge[] = [];

  constructor(
    private readonly db: ScipDatabase,
    private readonly files: readonly string[],
  ) {
    this.#files = files.map((path, file) => this.#takeApart(path, file));
  }

  build(imports: readonly (readonly FileImport[])[]): CodeUnits {
    this.#files.forEach((_, file) => this.#follow(file, imports[file]!));
    return { ...joined(this.#units, this.#needs, this.#ties), detours: this.#detours };
  }

  #add(file: number, part?: UnitPart): number {
    this.#units.push({
      file,
      parts: part ? [part] : [],
      stays: !part || isGenerated(this.db, this.files[file]!),
      within: null,
    });
    this.#needs.push(new Map());
    return this.#units.length - 1;
  }

  #need(unit: number, other: number, line: number): void {
    const needs = this.#needs[unit]!;
    if (unit !== other && !needs.has(other)) needs.set(other, [{ line, part: this.#units[other]!.parts[0] ?? null }]);
  }

  #needAll(unit: number, others: readonly number[], line: number): void {
    for (const other of others) this.#need(unit, other, line);
  }

  #isIn = (unit: number, file: FileParts): boolean => this.#files[this.#units[unit]!.file] === file;

  #takeApart(path: string, file: number): FileParts {
    const { symbol } = this.db.get<{ symbol: string }>(
      'SELECT g.symbol FROM documents d JOIN global_symbols g ON g.id = d.symbol_id WHERE d.relative_path = ?',
      path,
    )!;
    const loading = this.#add(file);
    const stretches: Stretch[] = [];
    const exported: number[] = [];
    for (const declaration of moduleDeclarations(this.db, path)) {
      const unit = this.#unitOf(declaration, file, loading);
      if (declaration.kind !== 'unpacked') stretches.push({ ...declaration, unit });
      if (unit !== null && declaration.exported) exported.push(unit);
    }
    return { path, symbol, loading, stretches, exported };
  }

  /** The unit of a declaration. Those of one symbol are one, and names unpacked together belong to what runs. */
  #unitOf(declaration: ModuleDeclaration, file: number, loading: number): number | null {
    const { symbol, kind, memberOf, startLine, endLine } = declaration;
    if (kind === 'type') return null;
    if (kind === 'unpacked') this.#bySymbol.set(symbol, loading);
    const part = { name: nameInFile(symbol).replace(/\(\)$/, ''), startLine, endLine };
    const known = this.#bySymbol.get(symbol);
    if (known !== undefined) {
      if (known !== loading) this.#units[known]!.parts.push(part);
      return known;
    }
    const unit = this.#add(file, part);
    this.#bySymbol.set(symbol, unit);
    if (symbol.endsWith('/')) this.#spaces.push([symbol, unit]);
    if (kind === 'variable') this.#variables.add(unit);
    const whole = memberOf && this.#bySymbol.get(memberOf.symbol);
    if (typeof whole === 'number') {
      this.#units[unit]!.within = whole;
      this.#need(whole, unit, startLine);
    }
    return unit;
  }

  #declaring(symbol: string): number | undefined {
    return (
      this.#bySymbol.get(symbol) ??
      this.#bySymbol.get(symbol.replace(/`<constructor>`\(\)\.$/, '')) ??
      this.#spaces.find(([space]) => symbol.startsWith(space))?.[1]
    );
  }

  /** Links the code of a file with what it uses, and finds imports that name another file than they are about. */
  #follow(file: number, imports: readonly FileImport[]): void {
    const { path } = this.#files[file]!;
    const { running, brought, members } = moduleUses(this.db, path, imports);
    const isBrought = this.#broughtUnits(brought);
    const used = new Set<number>();
    for (const use of running)
      for (const unit of this.#namedBy(use.symbol)) {
        const isOwn = this.#units[unit]!.file === file;
        const isLate = use.isLate && this.#units[unit]!.within === null;
        if (isOwn ? use.form === 'export' : isLate || !isBrought(unit)) continue;
        used.add(unit);
        this.#link(file, use, unit);
      }
    for (const one of brought) this.#followImport(file, one, used, members);
  }

  #link(file: number, use: RunningUse, unit: number): void {
    // `Class` in `Class.member` is about the member.
    if (use.symbol.endsWith('#') && use.member?.startsWith(use.symbol) && this.#bySymbol.has(use.member)) return;
    const { loading, stretches } = this.#files[file]!;
    const user = (use.form === 'export' ? null : stretches.findLast((one) => isAround(one, use))?.unit) ?? loading;
    this.#need(user, unit, use.line);
    if (use.isChange && this.#units[unit]!.file === file && this.#variables.has(unit))
      this.#ties.push({ source: user, target: unit });
  }

  /** Tells units that a file gets by an import that runs at once from those that a later one brings. */
  #broughtUnits(brought: readonly Brought[]): (unit: number) => boolean {
    const names = new Set(brought.flatMap((one) => one.names));
    const units = new Set([...names].map((name) => this.#declaring(name)));
    const files = new Set(brought.flatMap(({ targets }) => targets));
    const wholes = this.#files.some(({ path, symbol }) => files.has(path) && names.has(symbol));
    return (unit) => {
      const { file, within } = this.#units[unit]!;
      return wholes || units.has(unit) || (within !== null && units.has(within)) || files.has(this.#files[file]!.path);
    };
  }

  /** The unit that declares a symbol. For that of a file, all that the file exports. */
  #namedBy(symbol: string): number[] {
    const unit = this.#declaring(symbol);
    if (unit !== undefined) return [unit];
    const whole = symbol.endsWith('/') ? this.#files.find((one) => one.symbol === symbol) : undefined;
    return whole ? [whole.loading, ...whole.exported] : [];
  }

  #followImport(
    file: number,
    { targets, line, names, passes, all }: Brought,
    used: ReadonlySet<number>,
    members: ReadonlyMap<string, readonly string[]>,
  ): void {
    const { loading, path } = this.#files[file]!;
    const declaring = this.#declaringPlaces(names.flatMap((name) => members.get(name) ?? name));
    for (const through of this.#files.filter((one) => one.path !== path && targets.includes(one.path))) {
      const own = names.flatMap((name) => this.#namedBy(name)).filter((unit) => this.#isIn(unit, through));
      const to = declaring.filter((one) => one !== path && one !== through.path);
      const isAboutIt = names.length === 0 || passes || (to.length === 0 && own.length > 0);
      if (!isAboutIt) this.#detours.push({ from: path, line, through: through.path, to });
      // What nobody uses still brings the file, and so does an import that names nothing.
      else if (all || !own.some((unit) => used.has(unit)))
        this.#needAll(loading, [through.loading, ...(all ? through.exported : own)], line);
    }
  }

  /** The files that declare values of these names, or the packages they come from. */
  #declaringPlaces(names: readonly string[]): string[] {
    const ids = JSON.stringify([...this.db.symbolIds(names).values()]);
    const files = this.db.all<{ path: string }>(
      `SELECT DISTINCT d.relative_path AS path FROM json_each(?) one
         JOIN defn_enclosing_ranges r ON r.symbol_id = one.value JOIN documents d ON d.id = r.document_id
         JOIN global_symbols g ON g.id = one.value
        WHERE ifnull(g.documentation, '') NOT LIKE ? AND ifnull(g.documentation, '') NOT LIKE ?`,
      ids,
      '```ts\ninterface %',
      '```ts\ntype %',
    );
    const installed = this.db.all<{ symbol: string }>(
      `SELECT g.symbol FROM json_each(?) one JOIN global_symbols g ON g.id = one.value
        WHERE NOT EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = g.id AND m.role = 1)`,
      ids,
    );
    return [...new Set([...files.map(({ path }) => path), ...installed.map(({ symbol }) => packageOf(symbol))])]
      .filter(Boolean)
      .sort();
  }
}

const isAround = (
  { unit, startLine, startChar, endLine, endChar }: Stretch,
  { line, character }: RunningUse,
): boolean =>
  unit !== null &&
  (startLine < line || (startLine === line && startChar <= character)) &&
  (line < endLine || (line === endLine && character < endChar));
