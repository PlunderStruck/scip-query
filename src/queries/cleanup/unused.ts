/**
 * TypeScript and JavaScript code nothing runs. A file is in use when it can be
 * reached over imports from a file something loads. A declaration is in use
 * when code in such a file needs it: naming it in an import, an export or its
 * own body is not enough.
 */
import { entryPoints, type EntryReason } from '../../analysis/entry-points.js';
import { entryRoots, type EntryRoots } from '../../analysis/entry-roots.js';
import { sourceRole } from '../../analysis/source-roles.js';
import { getSourceLines, hasSuppressionCommentCategory } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import { namedFilePairs, projectImports, type FileImport } from '../../storage/file-imports.js';
import { looseNames } from '../../storage/loose-names.js';
import { fileOccurrences } from '../../storage/scip-occurrences.js';
import { nameInFile } from '../../symbols/symbol-parser.js';

export interface UnusedFile {
  file: string;
  loc: number;
  /** Files that import it, which are in the same list or are tests. */
  importedBy: string[];
}

export interface UnusedDeclaration {
  file: string;
  /** Zero-based, both included. */
  startLine: number;
  endLine: number;
  loc: number;
  symbol: string;
  symbolId: number;
  name: string;
  exported: boolean;
}

export interface UnusedCode {
  /** Files nothing loads and nothing in use imports. */
  files: UnusedFile[];
  /** Declarations in files in use that nothing in use needs. */
  declarations: UnusedDeclaration[];
  /** Files only tests import. */
  testOnlyFiles: UnusedFile[];
  /** Declarations only tests need. */
  testOnlyDeclarations: UnusedDeclaration[];
  /** Declarations that are exported although only their own file needs them. */
  needlessExports: UnusedDeclaration[];
}

/** What nobody in the project needs, and who else may. */
export interface UnusedReport extends UnusedCode {
  /** Published packages that some of it ships in and that have no `exports`, so that others can load it by path. */
  openPackages: string[];
}

/** Helpers for tests that live next to the code. Only tests using them is as it should be. */
const TEST_SUPPORT =
  /(?:^|[/._-])(?:fixtures?|mocks?|stubs?|fakes?|testing|storybook|test-?(?:helpers?|utils?|support|setup|harness|data|kit|cases?))(?:$|[/._-])/i;
const PLATFORM = /\.(?:web|native|ios|android|macos|windows|electron|browser|node|server|client)(?=\.[cm]?[jt]sx?$)/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
/** What `require` gives is unknown in TypeScript. In JavaScript the index follows it like an import. */
const TYPED_FILE = /\.[cm]?tsx?$/;
const CODE_FILE = /\.[cm]?[jt]sx?$/;

export function unusedCode(db: ScipDatabase): UnusedCode {
  const project = new ProjectUse(db);
  const { files, declarations, testOnlyFiles, testOnlyDeclarations, unneeded } = project.unused();
  return {
    files: files.map((file) => project.describe(file)),
    declarations: declarations.map(plain),
    testOnlyFiles: testOnlyFiles.map((file) => project.describe(file)),
    testOnlyDeclarations: testOnlyDeclarations.map(plain),
    needlessExports: project
      .usedOnlyAtHome()
      .filter((one) => !unneeded.has(one.symbolId) && !project.isKept(one))
      .map(plain),
  };
}

const plain = ({ byDefault: _byDefault, ranges: _ranges, ...declaration }: Candidate): UnusedDeclaration => declaration;

/** Zero-based, the end excluded. */
export interface SourceRange {
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
}

interface DeclarationRow extends SourceRange {
  symbolId: number;
  symbol: string;
  file: string;
  /** Symbol of the file, which starts the names of all it declares. */
  fileSymbol: string;
  /** 0: kept to the file, 1: exported, 2: exported by default. */
  exported: number;
  callable: number;
}

type Named = Pick<DeclarationRow, 'file' | 'startLine' | 'startChar' | 'symbol' | 'symbolId' | 'fileSymbol'>;

interface Candidate extends UnusedDeclaration {
  byDefault: boolean;
  /** Everywhere it is declared: overloads and merged declarations have several. */
  ranges: SourceRange[];
}

export interface Part extends Candidate {
  /** The class a method belongs to. */
  classId: number | undefined;
}

/** Who reaches what in the project, and what nobody needs. */
export class ProjectUse {
  /** Files whose own code the report is about. */
  readonly judged: readonly string[];
  /** Reached from something that runs in production. */
  readonly live: ReadonlySet<string>;
  /** The same and what tests reach. */
  readonly reached: ReadonlySet<string>;
  /** Files something other than an import loads. */
  readonly #entries: ReadonlySet<string>;
  readonly #ids: ReadonlyMap<string, number>;
  readonly #fileSymbols: ReadonlyMap<string, string>;
  readonly #imports: readonly FileImport[];
  readonly #importers = new Map<string, Set<string>>();
  /** Files that stand in for this one on another platform. An import resolves to one of them. */
  readonly #variants = new Map<string, readonly string[]>();
  /** Files whose exports are used by something the index does not show. */
  readonly #open: ReadonlySet<string>;
  /** Files of which someone may take the default export without naming it, with those who do. */
  readonly #loaders: ReadonlyMap<string, ReadonlySet<string>>;
  /** Declarations the project names as used from outside, and the classes of such methods. */
  readonly #roots: ReadonlySet<string>;

  constructor(private readonly db: ScipDatabase) {
    const documents = db.all<{ id: number; file: string; symbol: string }>(
      `SELECT d.id, d.relative_path AS file, g.symbol FROM documents d JOIN global_symbols g ON g.id = d.symbol_id
        WHERE d.hash IS NOT NULL ORDER BY d.relative_path`,
    );
    this.#ids = new Map(documents.map(({ id, file }) => [file, id]));
    this.#fileSymbols = new Map(documents.map(({ symbol, file }) => [file, symbol]));
    const files = [...this.#ids.keys()].filter((file) => CODE_FILE.test(file));
    const roles = new Map(files.map((file) => [file, sourceRole(file, db.config.architecture)]));
    this.judged = files.filter((file) => roles.get(file) === null && !DECLARATION_FILE.test(file));
    this.#imports = projectImports(db).filter(({ target }) => target !== null);
    const named = namedFilePairs(db);

    const graph = new Map<string, string[]>();
    const lead = (from: string, to: string): void => {
      const targets = graph.get(from);
      if (targets) targets.push(to);
      else graph.set(from, [to]);
    };
    for (const { file, target } of this.#imports) {
      if (file === target) continue;
      lead(file, target!);
      const importers = this.#importers.get(target!);
      if (importers) importers.add(file);
      else this.#importers.set(target!, new Set([file]));
    }
    for (const { from, to } of named) lead(from, to);
    for (const family of platformFamilies(files))
      for (const member of family) {
        const others = family.filter((other) => other !== member);
        for (const other of others) lead(member, other);
        this.#variants.set(member, others);
      }

    const reasons: Map<string, EntryReason | 'script' | 'generated' | 'declares-root'> = entryPoints(db, files);
    for (const [file, role] of roles) if (role && !reasons.has(file)) reasons.set(file, role);
    const lonely = this.judged.filter((file) => !reasons.has(file) && !this.#importers.has(file));
    for (const file of this.#scripts(lonely)) reasons.set(file, 'script');
    const roots = this.#configuredDeclarations(entryRoots(db.config));
    this.#roots = new Set(roots.map(({ symbol }) => symbol));
    for (const { file } of roots) if (!reasons.has(file)) reasons.set(file, 'declares-root');

    const entries = [...reasons.keys()];
    this.#entries = new Set(entries);
    this.live = reach(
      graph,
      entries.filter((file) => reasons.get(file) !== 'test'),
    );
    this.reached = reach(graph, entries);

    const closed = new Set(['test', 'script', 'declares-root']);
    const open = new Set(entries.filter((file) => !closed.has(reasons.get(file)!)));
    for (const file of this.#passedAround()) open.add(file);
    for (const { from, to } of named) if (reasons.get(from) === 'tool') open.add(to);
    this.#open = this.#withReexported(open);
    const loaders = new Map<string, Set<string>>();
    for (const { from, to } of [
      ...this.#imports.flatMap(({ file, target, form }) =>
        form === 'dynamic-import' || (form.endsWith('require') && TYPED_FILE.test(file))
          ? [{ from: file, to: target! }]
          : [],
      ),
      ...named,
    ])
      if (this.live.has(from)) loaders.set(to, (loaders.get(to) ?? new Set()).add(from));
    this.#loaders = loaders;
  }

  describe(file: string): UnusedFile {
    return { file, loc: getSourceLines(this.db, file).length, importedBy: this.importersOf(file) };
  }

  /** Files nothing loads. */
  get unusedFiles(): string[] {
    return this.judged.filter((file) => !this.reached.has(file));
  }

  readonly importersOf = (file: string): string[] => [...(this.#importers.get(file) ?? [])].sort();

  /** What nothing needs, and what only tests need. `unneeded` also holds what someone decided to keep. */
  unused() {
    const candidates = this.#withoutOpenMethods(this.#withoutUse())
      .filter((one) => !this.#isUsedUnseen(one))
      .sort(byPlace);
    const reported = candidates.filter((one) => !this.#isIntended(one));
    const byTests = this.#usedByTests(reported);
    return {
      files: this.unusedFiles,
      declarations: reported.filter(({ symbolId }) => !byTests.has(symbolId)),
      testOnlyFiles: this.judged.filter(
        (file) => this.reached.has(file) && !this.live.has(file) && !TEST_SUPPORT.test(file),
      ),
      testOnlyDeclarations: reported.filter(({ symbolId }) => byTests.has(symbolId)),
      unneeded: new Set(candidates.map(({ symbolId }) => symbolId)),
    };
  }

  /** Everything judged files in use declare that could be taken out, with the class of each method. */
  parts(): Part[] {
    const rows = this.#declarations('TRUE');
    const ids = new Map(rows.map(({ symbol, symbolId }) => [symbol, symbolId]));
    return candidates(
      rows.filter(({ symbol, fileSymbol, callable }) => {
        const path = symbol.slice(fileSymbol.length);
        return TOP_LEVEL.test(path) || (callable === 1 && METHOD.test(path));
      }),
    ).map((one) => {
      const home = this.#fileSymbols.get(one.file)!;
      const [, owner] = METHOD.exec(one.symbol.slice(home.length)) ?? [];
      const classId =
        owner === undefined ? undefined : waysToWrite(owner).flatMap((whole) => ids.get(home + whole) ?? [])[0];
      return Object.assign(one, { classId });
    });
  }

  /** Whether there is a reason to keep a declaration nothing needs. `whole` is the class of a method. */
  staysUnused(part: Part, whole: Part | undefined): boolean {
    if (whole && this.#isUsedUnseen(whole) && !this.#isPrivate(part)) return true;
    const { file, startLine, symbol, symbolId, ranges } = part;
    const fileSymbol = this.#fileSymbols.get(file)!;
    const row = { file, startLine, startChar: ranges[0]!.startChar, symbol, symbolId, fileSymbol };
    const isExempt = part.classId === undefined ? this.#isLeftOut(row) : !this.#isOwnMethod(row);
    return isExempt || this.isKept(part);
  }

  /** Whether a file is there for more than what it declares. */
  isMoreThanItsParts(file: string): boolean {
    return (
      this.#entries.has(file) ||
      this.#imports.some((one) => one.file === file && one.form.startsWith('reexport')) ||
      this.#runs(file)
    );
  }

  /** Leaves out methods that whoever takes their class from outside the index can call. */
  #withoutOpenMethods(found: readonly Candidate[]): Candidate[] {
    const classOf = ({ file, symbol }: Candidate): string | undefined => {
      const home = this.#fileSymbols.get(file)!;
      const [, owner] = METHOD.exec(symbol.slice(home.length)) ?? [];
      return owner && home + owner;
    };
    const names = [...new Set(found.flatMap((one) => classOf(one) ?? []))];
    const classes = candidates(
      this.#declarations('g.symbol IN (SELECT value FROM json_each(?))', JSON.stringify(names)),
    );
    const open = new Set(classes.filter((one) => this.#isUsedUnseen(one)).map(({ symbol }) => symbol));
    return found.filter((one) => !open.has(classOf(one) ?? '') || this.#isPrivate(one));
  }

  #isPrivate({ file, startLine, symbol }: Candidate): boolean {
    return HARD_PRIVATE.test(symbol) || /^\s*private\b/.test(getSourceLines(this.db, file)[startLine] ?? '');
  }

  /** Whether something out of sight may use it, or its author said to keep it. */
  isKept(one: Candidate): boolean {
    return this.#isUsedUnseen(one) || this.#isIntended(one);
  }

  #isIntended({ file, startLine, symbol }: Candidate): boolean {
    return this.#roots.has(symbol) || hasSuppressionCommentCategory(this.db, file, startLine, 'dead');
  }

  #configuredDeclarations({ namesSymbols, hasSymbol }: EntryRoots): { file: string; symbol: string }[] {
    if (!namesSymbols) return [];
    return this.db
      .all<{ file: string; symbol: string }>(
        `SELECT d.relative_path AS file, g.symbol
           FROM defn_enclosing_ranges r
           JOIN documents d ON d.id = r.document_id
           JOIN global_symbols g ON g.id = r.symbol_id
          WHERE d.hash IS NOT NULL AND r.symbol_id != d.symbol_id`,
      )
      .filter(({ symbol }) => hasSymbol(symbol))
      .flatMap(({ file, symbol }) => {
        const home = this.#fileSymbols.get(file)!;
        const [, owner] = METHOD.exec(symbol.slice(home.length)) ?? [];
        return owner === undefined
          ? [{ file, symbol }]
          : [
              { file, symbol },
              { file, symbol: home + owner },
            ];
      });
  }

  /** Declarations of files in use that no code in use needs. */
  #withoutUse(): Candidate[] {
    const rows = this.#declarations(
      `NOT EXISTS (SELECT 1 FROM mentions m JOIN chunks c ON c.id = m.chunk_id
                    WHERE m.symbol_id = r.symbol_id AND m.role = 0 AND c.document_id NOT IN outsiders)`,
    );
    const constructed = this.#used(
      rows.filter(({ symbol }) => symbol.endsWith('#')).map(({ symbol }) => constructorOf(symbol)),
    );
    const unneeded = rows.filter(({ symbol }) => !constructed.has(constructorOf(symbol)));
    return candidates(this.#independent(unneeded, new Set(unneeded.map(({ symbol }) => symbol))));
  }

  /** Leaves out parts of something larger, and what is there for a reason other than being used by name. */
  #independent(rows: readonly DeclarationRow[], wholes: ReadonlySet<string>): DeclarationRow[] {
    return rows.filter((row) => {
      const path = row.symbol.slice(row.fileSymbol.length);
      if (TOP_LEVEL.test(path)) return !this.#isLeftOut(row);
      const [, owner] = METHOD.exec(path) ?? [];
      return owner !== undefined && row.callable === 1 && !wholes.has(row.fileSymbol + owner) && this.#isOwnMethod(row);
    });
  }

  /** Exported declarations only code of their own file needs. */
  usedOnlyAtHome(): Candidate[] {
    const rows = this.#declarations(
      `r.exported > 0
         AND NOT EXISTS (SELECT 1 FROM mentions m JOIN chunks c ON c.id = m.chunk_id
                          WHERE m.symbol_id = r.symbol_id AND m.role = 0 AND c.document_id != r.document_id)`,
    );
    const constructed = this.#used(
      rows.filter(({ symbol }) => symbol.endsWith('#')).map(({ symbol }) => constructorOf(symbol)),
    );
    return candidates(
      rows.filter(
        (row) =>
          TOP_LEVEL.test(row.symbol.slice(row.fileSymbol.length)) &&
          !constructed.has(constructorOf(row.symbol)) &&
          !this.#isInComment(row),
      ),
    ).sort(byPlace);
  }

  /** Whether it is a `@typedef`. All of those are exported, without a way to keep one to its file. */
  #isInComment({ file, startLine }: DeclarationRow): boolean {
    return !TYPED_FILE.test(file) && /^\s*(?:\/\*\*|\*)/.test(getSourceLines(this.db, file)[startLine] ?? '');
  }

  /** Whether something the index does not show may use it. */
  #isUsedUnseen(one: Candidate): boolean {
    return this.isOpen(one) || (one.exported && this.#isTakenByName(one.file, one.name));
  }

  /** Whether its file or an export hands it to users outside the index. */
  isOpen({ file, exported, byDefault, symbol, symbolId }: Candidate): boolean {
    if (!exported) return false;
    if (this.#open.has(file) || (byDefault && this.#loaders.has(file))) return true;
    if (this.#variants.has(file) && this.#isUsedInVariant(file, symbol)) return true;
    return this.#republished.has(symbolId) || this.#loadedWhole.has(file);
  }

  /**
   * Whether a file that loads this one at run time holds the name somewhere the
   * index cannot explain. The type of what it gets can be hard to follow.
   */
  #isTakenByName(file: string, name: string): boolean {
    const word = new RegExp(
      String.raw`(?<![\w$])${name.replace(/\W+$/, '').replaceAll('$', String.raw`\$`)}(?![\w$])`,
      'g',
    );
    return [...(this.#loaders.get(file) ?? [])].some((loader) =>
      getSourceLines(this.db, loader).some((text, line) =>
        [...text.matchAll(word)].some(({ index }) => !this.#explained(loader).has(`${line}:${index}`)),
      ),
    );
  }

  /** Places of the names in a file that the index knows the meaning of. */
  #explained(file: string): ReadonlySet<string> {
    let places = this.#explainedPlaces.get(file);
    if (!places) {
      places = new Set(
        (fileOccurrences(this.db, file) ?? []).map(({ startLine, startChar }) => `${startLine}:${startChar}`),
      );
      this.#explainedPlaces.set(file, places);
    }
    return places;
  }
  readonly #explainedPlaces = new Map<string, ReadonlySet<string>>();

  /** Whether code in use needs the same export of a file for another platform. */
  #isUsedInVariant(file: string, symbol: string): boolean {
    const home = this.#fileSymbols.get(file)!;
    const twins = this.#variants
      .get(file)!
      .flatMap((other) =>
        this.#fileSymbols.has(other) ? [this.#fileSymbols.get(other)! + symbol.slice(home.length)] : [],
      );
    return this.#used(twins).size > 0;
  }

  /** Symbols that code only tests reach needs. */
  #usedByTests(symbols: readonly UnusedDeclaration[]): Set<number> {
    const names = new Map([...this.#ids].map(([file, id]) => [id, file]));
    return new Set(
      this.db
        .all<{ symbolId: number; document: number }>(
          `SELECT DISTINCT m.symbol_id AS symbolId, c.document_id AS document
             FROM mentions m JOIN chunks c ON c.id = m.chunk_id
            WHERE m.role = 0 AND m.symbol_id IN (SELECT value FROM json_each(?))`,
          JSON.stringify(symbols.map(({ symbolId }) => symbolId)),
        )
        .filter(({ document }) => this.reached.has(names.get(document) ?? ''))
        .map(({ symbolId }) => symbolId),
    );
  }

  /** Symbols a file that is open to others names in an export. */
  get #republished(): ReadonlySet<number> {
    return (this.#republishedOnce ??= new Set(
      this.db
        .all<{ id: number }>(
          `SELECT DISTINCT m.symbol_id AS id
             FROM chunks c JOIN mentions m ON m.chunk_id = c.id
            WHERE m.role = 2 AND c.document_id IN (SELECT value FROM json_each(?))`,
          JSON.stringify([...this.#open].map((file) => this.#ids.get(file))),
        )
        .map(({ id }) => id),
    ));
  }
  #republishedOnce?: ReadonlySet<number>;

  /** Files loaded at run time whose exports nobody names, so that the loader passes them on whole. */
  get #loadedWhole(): ReadonlySet<string> {
    if (this.#loadedWholeOnce) return this.#loadedWholeOnce;
    const loaded = [...this.#loaders.keys()].flatMap((file) => this.#ids.get(file) ?? []);
    const named = new Set(
      this.db
        .all<{ file: string }>(
          `SELECT DISTINCT d.relative_path AS file
             FROM json_each(?) loaded
             JOIN documents d ON d.id = loaded.value
             JOIN defn_enclosing_ranges r ON r.document_id = d.id AND r.exported > 0
            WHERE EXISTS (SELECT 1 FROM mentions m JOIN chunks c ON c.id = m.chunk_id
                           WHERE m.symbol_id = r.symbol_id AND m.role = 0 AND c.document_id != d.id)`,
          JSON.stringify(loaded),
        )
        .map(({ file }) => file),
    );
    return (this.#loadedWholeOnce = new Set([...this.#loaders.keys()].filter((file) => !named.has(file))));
  }
  #loadedWholeOnce?: ReadonlySet<string>;

  /** Declarations in judged files in use that meet a condition on `defn_enclosing_ranges r`. */
  #declarations(condition: string, ...parameters: string[]): DeclarationRow[] {
    const outsiders = [...this.#ids].filter(([file]) => !this.live.has(file)).map(([, id]) => id);
    const judged = new Set(this.judged);
    return this.db
      .all<DeclarationRow>(
        `WITH outsiders(id) AS MATERIALIZED (SELECT value FROM json_each(?))
         SELECT r.symbol_id AS symbolId, g.symbol, d.relative_path AS file, home.symbol AS fileSymbol,
                r.start_line AS startLine, r.start_char AS startChar, r.end_line AS endLine,
                r.end_char AS endChar, r.exported, r.symbol_id IN (SELECT symbol_id FROM functions) AS callable
           FROM defn_enclosing_ranges r
           JOIN documents d ON d.id = r.document_id
           JOIN global_symbols home ON home.id = d.symbol_id
           JOIN global_symbols g ON g.id = r.symbol_id
          WHERE r.symbol_id != d.symbol_id AND d.id NOT IN outsiders AND ${condition}`,
        JSON.stringify(outsiders),
        ...parameters,
      )
      .filter(({ file }) => judged.has(file));
  }

  /** The symbols among these that code in use needs. */
  #used(symbols: readonly string[]): Set<string> {
    return new Set(
      this.db
        .all<{ symbol: string }>(
          `SELECT g.symbol FROM json_each(?) wanted JOIN global_symbols g ON g.symbol = wanted.value
            WHERE EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = g.id AND m.role = 0)`,
          JSON.stringify(symbols),
        )
        .map(({ symbol }) => symbol),
    );
  }

  /** Files whose module object itself is handed to other code, which can then read any export. */
  #passedAround(): string[] {
    return this.db
      .all<{ file: string; user: string }>(
        `SELECT DISTINCT d.relative_path AS file, u.relative_path AS user
           FROM documents d
           JOIN mentions m ON m.symbol_id = d.symbol_id AND m.role = 0
           JOIN chunks c ON c.id = m.chunk_id
           JOIN documents u ON u.id = c.document_id`,
      )
      .filter(({ user }) => this.live.has(user))
      .map(({ file }) => file);
  }

  /** What `export * from` in an open file leads to is open too. */
  #withReexported(open: ReadonlySet<string>): Set<string> {
    const graph = new Map<string, string[]>();
    for (const { file, target, form } of this.#imports)
      if (form === 'reexport-all') graph.set(file, [...(graph.get(file) ?? []), target!]);
    return reach(graph, open);
  }

  /** Files nobody imports that do something when they are run, or offer nothing to import. */
  #scripts(files: readonly string[]): string[] {
    const offering = new Set(
      this.db
        .all<{ file: string }>(
          `SELECT d.relative_path AS file FROM documents d
            WHERE EXISTS (SELECT 1 FROM defn_enclosing_ranges r WHERE r.document_id = d.id AND r.exported > 0)`,
        )
        .map(({ file }) => file),
    );
    for (const { file, form } of this.#imports) if (form === 'reexport' || form === 'reexport-all') offering.add(file);
    return files.filter((file) => !offering.has(file) || this.#runs(file));
  }

  /** Whether the file calls something outside every declaration. */
  #runs(file: string): boolean {
    const ranges = this.db.all<{ from: number; fromChar: number; to: number; toChar: number }>(
      `SELECT r.start_line AS "from", r.start_char AS fromChar, r.end_line AS "to", r.end_char AS toChar
         FROM defn_enclosing_ranges r JOIN documents d ON d.id = r.document_id
        WHERE d.relative_path = ? AND r.symbol_id != d.symbol_id`,
      file,
    );
    return (fileOccurrences(this.db, file) ?? []).some(
      ({ form, startLine, startChar }) =>
        (form === 'call' || form === 'construct') &&
        !ranges.some(
          ({ from, fromChar, to, toChar }) =>
            (startLine > from || (startLine === from && startChar >= fromChar)) &&
            (startLine < to || (startLine === to && startChar < toChar)),
        ),
    );
  }

  /**
   * Whether it is there for another reason than to be used by its name: `_unused`, `omitted` in
   * `{ omitted, ...rest }`, all that `module.exports = value` exports, or a type that a comment declares.
   */
  #isLeftOut({ file, startLine, startChar, symbol, fileSymbol }: Named): boolean {
    if (symbol.startsWith('_', fileSymbol.length) || symbol === `${fileSymbol}exports.`) return true;
    const lines = getSourceLines(this.db, file);
    if (/^\s*(?:\*|\/\*\*(?!.*\*\/))/.test((lines[startLine] ?? '').slice(0, startChar))) return true;
    const [first = '', ...rest] = lines.slice(startLine, startLine + 20);
    return /^[^{}=;()]*\.\.\.[\w$]+\s*\}/.test([first.slice(startChar), ...rest].join('\n'));
  }

  /** Whether only code that names the method could call it: nothing it extends, implements or is decorated with does. */
  #isOwnMethod({ file, startLine, symbol, symbolId, fileSymbol }: Named): boolean {
    if (HARD_PRIVATE.test(symbol)) return true;
    const owner = METHOD.exec(symbol.slice(fileSymbol.length))![1]!;
    const name = METHOD_NAME.exec(symbol)?.[1];
    if (name === undefined || CALLED_BY_LANGUAGE.has(name) || this.#namedElsewhere(name, symbolId)) return false;
    const lines = getSourceLines(this.db, file);
    if (/^\s*@|\boverride\b/.test(lines[startLine] ?? '') || /^\s*@/.test(lines[startLine - 1] ?? '')) return false;
    const type = new RegExp(String.raw`\bclass\s+${owner.slice(0, -1).replaceAll('$', String.raw`\$`)}\b([^{]*)`).exec(
      lines.slice(0, startLine + 1).join('\n'),
    );
    return type !== null && !/\b(?:extends|implements)\b/.test(type[1]!);
  }

  /** Whether some other symbol of that name is needed, or a member of an unknown owner, through which the method could be called. */
  #namedElsewhere(name: string, except: number): boolean {
    this.#loose ??= looseNames(this.db);
    return (
      this.#loose.has(name) ||
      this.db.get(
        `SELECT 1 FROM global_symbols g JOIN mentions m ON m.symbol_id = g.id AND m.role = 0
          WHERE g.display_name = ? COLLATE NOCASE AND g.id != ? LIMIT 1`,
        name,
        except,
      ) !== undefined
    );
  }
  #loose?: ReadonlySet<string>;
}

/** What `Name#` can be declared as: a class, a constructor function, or a constant that holds a class. */
const waysToWrite = (owner: string): string[] => [owner, `${owner.slice(0, -1)}().`, `${owner.slice(0, -1)}.`];

const NAME = String.raw`(?:[\w$+-]+|\`[^\`]+\`)`;
/** `declare global` and `declare module 'other'` add to something else, and are not there to be used by name. */
const TOP_LEVEL = new RegExp(String.raw`^(?!global/|\`[^\`]*\`/)${NAME}(?:\(\)\.|\.|#|/)$`);
const METHOD = new RegExp(String.raw`^(${NAME}#)${NAME}(?:\(\))?\.$`);
/** `#name()`, which nothing outside the class can call. */
const HARD_PRIVATE = /#`#[^`]*`\(\)\.$/;
const METHOD_NAME = /#([\w$]+)(?:\(\))?\.$/;
const CALLED_BY_LANGUAGE: ReadonlySet<string> = new Set([
  'toJSON',
  'toString',
  'valueOf',
  'then',
  'next',
  'return',
  'throw',
  'handleEvent',
  'connectedCallback',
  'disconnectedCallback',
  'attributeChangedCallback',
  'adoptedCallback',
]);

const constructorOf = (symbol: string): string => `${symbol}\`<constructor>\`().`;

/** One entry per symbol, from its first declaration, with the lines of all of them counted. */
function candidates(rows: readonly DeclarationRow[]): Candidate[] {
  const found = new Map<number, Candidate>();
  for (const { symbolId, symbol, file, startLine, startChar, endLine, endChar, exported } of rows) {
    const loc = endLine - startLine + 1;
    const range = { startLine, startChar, endLine, endChar };
    const known = found.get(symbolId);
    if (known) {
      known.loc += loc;
      known.ranges.push(range);
    } else
      found.set(symbolId, {
        file,
        startLine,
        endLine,
        loc,
        symbol,
        symbolId,
        // Working it out takes time, and most candidates turn out to be in use.
        get name() {
          return nameInFile(symbol);
        },
        exported: exported > 0,
        byDefault: exported === 2,
        ranges: [range],
      });
  }
  for (const one of found.values()) {
    if (one.ranges.length === 1) continue;
    one.ranges.sort((left, right) => left.startLine - right.startLine || left.startChar - right.startChar);
    [one.startLine, one.endLine] = [one.ranges[0]!.startLine, one.ranges[0]!.endLine];
  }
  return [...found.values()];
}

const byPlace = (left: UnusedDeclaration, right: UnusedDeclaration): number =>
  left.file === right.file ? left.startLine - right.startLine : left.file < right.file ? -1 : 1;

/** Variants of one module for several platforms, of which an import names one or none. */
function platformFamilies(files: readonly string[]): string[][] {
  const families = new Map<string, string[]>();
  const variants = files.filter((file) => PLATFORM.test(file));
  if (variants.length === 0) return [];
  const known = new Set(files);
  for (const file of variants) {
    const base = file.replace(PLATFORM, '').replace(CODE_FILE, '');
    const family =
      families.get(base) ??
      ['.ts', '.tsx', '.js', '.jsx', '.d.ts'].map((ending) => base + ending).filter((name) => known.has(name));
    families.set(base, [...family, file]);
  }
  return [...families.values()].filter((family) => family.length > 1);
}

function reach(graph: ReadonlyMap<string, readonly string[]>, from: Iterable<string>): Set<string> {
  const seen = new Set(from);
  const queue = [...seen];
  for (let file = queue.pop(); file !== undefined; file = queue.pop())
    for (const next of graph.get(file) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  return seen;
}
