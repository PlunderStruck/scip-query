/**
 * TypeScript and JavaScript code nothing runs. A file is in use when it can be
 * reached over imports from a file something loads. A declaration is in use
 * when code in such a file needs it: naming it in an import, an export or its
 * own body is not enough.
 */
import { entryPoints, type Entry, type EntryReason, type Offer } from '../../analysis/entry-points.js';
import { entryRoots, type EntryRoots } from '../../analysis/entry-roots.js';
import { memberMentions, pathMentions, type Mention } from '../../analysis/file-mentions.js';
import { CodeFolders, folderLoads, type FolderLoad } from '../../analysis/folder-loads.js';
import { sourceRole } from '../../analysis/source-roles.js';
import { reach } from '../../domain/reach.js';
import { linkedSources } from '../../platform/project-listing.js';
import { getSourceLines, hasSuppressionCommentCategory } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import {
  namedFilePairs,
  namedFolders,
  projectImports,
  unknownLoads,
  type FileImport,
} from '../../storage/file-imports.js';
import { looseNames } from '../../storage/loose-names.js';
import { fileOccurrences } from '../../storage/scip-occurrences.js';
import { nameInFile } from '../../symbols/symbol-parser.js';
import { FileGraph } from './file-graph.js';
import { PlatformExports } from './platform-exports.js';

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

/** Helpers for tests that live next to the code. Only tests using them is as it should be. */
const TEST_SUPPORT =
  /(?:^|[/._-])(?:fixtures?|mocks?|stubs?|fakes?|testing|storybook|test-?(?:helpers?|utils?|support|setup|harness|data|kit|cases?))(?:$|[/._-])/i;
const DECLARATION_FILE = /\.d(?:\.[^./]+)?\.[cm]?ts$/;
/** What `require` gives is unknown in TypeScript. In JavaScript the index follows it like an import. */
const TYPED_FILE = /\.[cm]?tsx?$/;
/** Pages for people, and workflows, which name folders to tell when to run. */
const NOT_CODE = /^\.github\/|\.(?:mdx|html)$/;
/** What a tool takes from a file by itself. Of such functions, those of view libraries give something to import. */
const DEFINES_FOR_LOADER =
  /^export default define(?!Component|Store|Messages?|Props|Emits|(?:Async|Custom)\w*)[A-Z]\w*\s*[(<]/m;
const CODE_FILE = /\.[cm]?[jt]sx?$/;
/** `import(path)` or `require('./' + name)`, but not `import('./name')`. */
const LOADED_BY_PATH = /(?<![\w$.])(?:import|require)\s*\(\s*(?!(?:\/\*.*?\*\/\s*)*(['"`])[^'"`$]*\1\s*[,)])/;

/** Without what only this module needs to know. */
export const plain = ({
  file,
  startLine,
  endLine,
  loc,
  symbol,
  symbolId,
  name,
  exported,
}: UnusedDeclaration): UnusedDeclaration => ({ file, startLine, endLine, loc, symbol, symbolId, name, exported });

type Reason = EntryReason | 'script' | 'generated' | 'declares-root' | 'mentioned';
/** What only starts such a file, or takes one thing of it, does not see its other exports. */
const CLOSED: ReadonlySet<Reason> = new Set(['test', 'script', 'declares-root']);

/** What happens when a file loads, beyond declaring things. */
enum Runs {
  Nothing,
  /** The file hands a class of its own to someone. */
  OffersItself,
  Something,
  /** A decorator is told about the class or the member. */
  Decorated,
}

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
  callable: boolean;
  runs: Runs;
}

type Named = Pick<DeclarationRow, 'file' | 'startLine' | 'startChar' | 'symbol' | 'fileSymbol'>;
type Method = Pick<DeclarationRow, 'symbol' | 'symbolId' | 'fileSymbol' | 'runs'>;

class Candidate implements UnusedDeclaration {
  readonly file: string;
  startLine: number;
  endLine: number;
  loc = 0;
  readonly symbol: string;
  readonly symbolId: number;
  readonly exported: boolean;
  readonly byDefault: boolean;
  /** Without it the program does something else, unless this is `Nothing`. */
  runs = Runs.Nothing;
  /** Everywhere it is declared: overloads and merged declarations have several. */
  readonly ranges: SourceRange[] = [];

  constructor({ file, startLine, endLine, symbol, symbolId, exported }: DeclarationRow) {
    this.file = file;
    this.startLine = startLine;
    this.endLine = endLine;
    this.symbol = symbol;
    this.symbolId = symbolId;
    this.exported = exported > 0;
    this.byDefault = exported === 2;
  }

  /** Working it out takes time, and most candidates turn out to be in use. */
  get name(): string {
    return nameInFile(this.symbol);
  }

  add({ startLine, startChar, endLine, endChar, runs }: DeclarationRow): void {
    this.loc += endLine - startLine + 1;
    this.runs ||= runs;
    this.ranges.push({ startLine, startChar, endLine, endChar });
  }
}

export interface Part extends Candidate {
  /** The class a method belongs to. */
  classId: number | undefined;
}

/** Files that hand their exports to users outside the index. */
export class OpenFiles {
  constructor(
    private readonly db: ScipDatabase,
    private readonly ids: ReadonlyMap<string, number>,
    readonly files: ReadonlySet<string>,
  ) {}

  /** Whether one of them passes on what another file declares, in an export. */
  passOn(symbol: string, id: number): boolean {
    return (this.#naming.get(id) ?? []).some((file) =>
      fileOccurrences(this.db, file)?.some((one) => one.symbol === symbol && one.form === 'export'),
    );
  }

  /** Those that import or export a symbol. */
  get #naming(): ReadonlyMap<number, readonly string[]> {
    if (this.#namingOnce) return this.#namingOnce;
    const files = new Map<number, string[]>();
    for (const { id, file } of this.db.all<{ id: number; file: string }>(
      `SELECT DISTINCT m.symbol_id AS id, d.relative_path AS file
         FROM chunks c JOIN mentions m ON m.chunk_id = c.id JOIN documents d ON d.id = c.document_id
        WHERE m.role = 2 AND c.document_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...this.files].map((file) => this.ids.get(file))),
    ))
      files.set(id, [...(files.get(id) ?? []), file]);
    return (this.#namingOnce = files);
  }
  #namingOnce?: ReadonlyMap<number, readonly string[]>;
}

/** Who reaches what in the project, and what nobody needs. */
export class ProjectUse {
  /** Files whose own code the report is about. */
  readonly judged: readonly string[];
  /** Reached from something that runs in production. */
  readonly live: ReadonlySet<string>;
  /** The same and what tests reach. */
  readonly reached: ReadonlySet<string>;
  /** Files nothing imports or loads, but that some text names. */
  readonly mentioned: ReadonlyMap<string, Mention>;
  /** Files something other than an import loads. */
  readonly #entries: ReadonlySet<string>;
  readonly #ids: ReadonlyMap<string, number>;
  readonly #fileSymbols: ReadonlyMap<string, string>;
  readonly #imports: readonly FileImport[];
  /** Files that do something when they load, outside of what they declare. */
  readonly #runs: ReadonlyMap<string, Runs>;
  readonly #graph: FileGraph;
  /** Files whose exports are used by something the index does not show. */
  readonly open: OpenFiles;
  readonly #platforms: PlatformExports;
  readonly #folderLoads: readonly FolderLoad[];
  /** The same without users of published packages. */
  readonly openAtHome: OpenFiles;
  /** Files of which someone may take the default export without naming it, with those who do. */
  readonly #loaders: ReadonlyMap<string, ReadonlySet<string>>;
  /** Declarations the project names as used from outside, and the classes of such methods. */
  readonly #roots: ReadonlySet<string>;

  /** With `published`, what a published package offers counts only when the project itself uses it. */
  constructor(
    private readonly db: ScipDatabase,
    { published = false }: { published?: boolean } = {},
  ) {
    const documents = db.all<{ id: number; file: string; symbol: string; runs: Runs | null }>(
      `SELECT d.id, d.relative_path AS file, g.symbol, r.runs
         FROM documents d
         JOIN global_symbols g ON g.id = d.symbol_id
         LEFT JOIN defn_enclosing_ranges r ON r.symbol_id = d.symbol_id AND r.document_id = d.id
        WHERE d.hash IS NOT NULL ORDER BY d.relative_path`,
    );
    this.#runs = new Map(documents.map(({ file, runs }) => [file, runs ?? Runs.Nothing]));
    this.#ids = new Map(documents.map(({ id, file }) => [file, id]));
    this.#fileSymbols = new Map(documents.map(({ symbol, file }) => [file, symbol]));
    const files = [...this.#ids.keys()].filter((file) => CODE_FILE.test(file));
    const roles = new Map(files.map((file) => [file, sourceRole(db, file)]));
    this.#imports = projectImports(db).filter(({ target }) => target !== null);
    const named = namedFilePairs(db);

    this.#graph = new FileGraph(files, this.#imports, named);
    this.#platforms = new PlatformExports(db, this.#graph, this.#imports, this.#fileSymbols);

    const entries = entryPoints(db, files);
    const reasons = this.#reasons(entries, published);
    const atHome = this.#reasons(entries, true);
    /** Files that only users of a published package may need, with what else loads them. */
    const offered = [...entries.keys()]
      .filter((file) => reasons.get(file) !== atHome.get(file))
      .map((file) => [file, atHome.get(file)] as const);
    this.judged = files.filter(
      (file) => roles.get(file) === null && !DECLARATION_FILE.test(file) && reasons.get(file) !== 'example',
    );
    const add = (found: Iterable<string>, reason: Reason): void => {
      for (const file of found) if (!reasons.has(file)) reasons.set(file, reason);
    };
    for (const [file, role] of roles) if (role) add([file], role);
    const lonely = this.judged.filter(
      (file) => !reasons.has(file) && this.importersOf(file).every((user) => roles.get(user) === 'test'),
    );
    add(
      lonely.filter((file) => DEFINES_FOR_LOADER.test(getSourceLines(db, file).join('\n'))),
      'framework',
    );
    add(this.#scripts(lonely), 'script');
    const roots = this.#configuredDeclarations(entryRoots(db.config));
    this.#roots = new Set(roots.map(({ symbol }) => symbol));
    add(
      roots.map(({ file }) => file),
      'declares-root',
    );
    for (const { user, file } of this.#usersOfGlobals(this.#graph.reach(reasons.keys())))
      this.#graph.addUse(user, file);
    const inProduction = (): Set<string> =>
      this.#graph.reach([...reasons].flatMap(([file, reason]) => (reason === 'test' ? [] : [file])));
    const live = inProduction();
    const { byName, loads } = this.#findMentions(live, reasons);
    this.#folderLoads = loads;
    const byFolder = loads.flatMap(({ place, files }) => files.map((file) => [file, place] as const));
    this.mentioned = new Map([
      ...byName,
      ...byFolder.reverse().filter(([file]) => !live.has(file) && !reasons.has(file)),
    ]);
    for (const file of this.mentioned.keys()) reasons.set(file, 'mentioned');

    this.#entries = new Set(reasons.keys());
    this.live = inProduction();
    this.reached = this.#graph.reach(this.#entries);
    const used = named.filter(({ from }) => this.live.has(from));
    this.open = this.#openFiles(reasons, used);
    this.openAtHome = offered.length === 0 ? this.open : this.#openFiles(new Map([...reasons, ...offered]), used);
    this.#loaders = this.#findLoaders(used);
  }

  /** Why something loads each file, leaving out users of published packages when only the project counts. */
  #reasons(entries: ReadonlyMap<string, Entry>, isHomeOnly: boolean): Map<string, Reason> {
    return new Map(
      [...entries].flatMap(([file, entry]) => {
        const reason = this.#reasonOf(file, entry, isHomeOnly);
        return reason ? [[file, reason]] : [];
      }),
    );
  }

  #reasonOf(file: string, { reasons: [first, second], offers }: Entry, isHomeOnly: boolean): Reason | undefined {
    if (first !== 'package' || offers.length === 0) return first;
    const isPublic = offers.some(({ isPrivate }) => !isPrivate);
    if (isPublic && !isHomeOnly) return first;
    if (offers.every((offer) => this.#isOfferedHere(file, offer))) return second;
    // The main file of a program is there to be run.
    return isPublic ? (second ?? 'script') : first;
  }

  /** Whether the project itself imports what a package offers, so that those imports tell all, or would have to. */
  #isOfferedHere(file: string, { folder, isNamed }: Offer): boolean {
    const isOutside = (user: string): boolean =>
      folder !== '' && !user.startsWith(`${folder}/`) && sourceRole(this.db, user) !== 'test';
    return !isNamed || this.importersOf(file).some(isOutside);
  }

  /** `named` are files whose path stands in a file that is in use. */
  #openFiles(
    reasons: ReadonlyMap<string, Reason | undefined>,
    named: ReadonlyArray<{ from: string; to: string }>,
  ): OpenFiles {
    const passingOn = new Set(
      [...new Set(named.map(({ from }) => from))].filter(
        (file) => reasons.get(file) === 'tool' || this.#getsModulesByPath(file),
      ),
    );
    return new OpenFiles(
      this.db,
      this.#ids,
      this.#withReexported([
        ...[...reasons].flatMap(([file, reason]) => (!reason || CLOSED.has(reason) ? [] : [file])),
        ...this.#passedAround(),
        ...this.#graph.describedApart,
        ...this.#folderLoads.flatMap(({ files, takesAll }) => (takesAll ? files : [])),
        ...named.flatMap(({ from, to }) => (passingOn.has(from) ? [to] : [])),
      ]),
    );
  }

  #findLoaders(named: ReadonlyArray<{ from: string; to: string }>): Map<string, Set<string>> {
    const loaders = new Map<string, Set<string>>();
    const add = (from: string, to: string): void => {
      loaders.set(to, (loaders.get(to) ?? new Set()).add(from));
    };
    for (const { file, target, form } of this.#imports) {
      const isUntyped = form === 'dynamic-import' || (form.endsWith('require') && TYPED_FILE.test(file));
      if (isUntyped && this.live.has(file)) add(file, target!);
    }
    for (const { from, to } of named) add(from, to);
    return loaders;
  }

  /** Whether nothing tells what a file does with the modules it names by their paths. A worker gets no module. */
  #getsModulesByPath(file: string): boolean {
    return LOADED_BY_PATH.test(getSourceLines(this.db, file).join('\n'));
  }

  /** Who uses what files declare for everybody, in `declare global`. That takes no import. */
  #usersOfGlobals(reached: ReadonlySet<string>): { user: string; file: string }[] {
    return this.db.all(
      `SELECT DISTINCT d.relative_path AS file, u.relative_path AS user
         FROM json_each(?) one
         JOIN documents d ON d.id = one.value
         JOIN defn_enclosing_ranges r ON r.document_id = d.id
         JOIN mentions m ON m.symbol_id = r.symbol_id AND m.role = 0
         JOIN chunks c ON c.id = m.chunk_id AND c.document_id != d.id
         JOIN documents u ON u.id = c.document_id`,
      JSON.stringify(this.judged.flatMap((file) => (reached.has(file) ? [] : this.#ids.get(file)!))),
    );
  }

  /**
   * Places that name files which nothing leads to, and those that name folders something may load files from. `live` is
   * what runs in production, and `reasons` say why files are loaded.
   */
  #findMentions(
    live: ReadonlySet<string>,
    reasons: ReadonlyMap<string, Reason>,
  ): { byName: ReadonlyMap<string, Mention>; loads: FolderLoad[] } {
    const folders = new CodeFolders(
      this.judged,
      this.judged.filter((file) => (reasons.has(file) ? reasons.get(file) === 'script' : !live.has(file))),
      (file) => this.importersOf(file).some((user) => live.has(user)),
    );
    const reached = this.#graph.reach(reasons.keys());
    const unreached = this.judged.filter((file) => !reached.has(file));
    const importing = new Set(this.#imports.map(({ file, line }) => `${file}:${line}`));
    const found = pathMentions(
      this.db.config.projectRoot,
      {
        files: unreached,
        folders: folders.names,
        // Plugins are often loaded by the name of their folder, which a setting holds.
        byFolder: unknownLoads(this.db).length > 0,
      },
      { isKnown: ({ file, line }) => importing.has(`${file}:${line}`), isCode: (file) => this.#ids.has(file) },
    );
    const inCode = namedFolders(this.db).filter(({ file }) => live.has(file));
    const inText = found.folders
      .filter(({ file }) => !NOT_CODE.test(file))
      .map(({ folder, ...place }) => ({ ...place, path: `./${folder}`, isHanded: false }));
    return {
      byName: new Map([...this.#linksTo(unreached), ...found.files]),
      loads: folderLoads(folders, [...inCode, ...inText]),
    };
  }

  /** Who gives a file another name has something look for it there. */
  #linksTo(files: readonly string[]): Array<[string, Mention]> {
    const asked = new Set(files);
    return [...linkedSources(this.db.config.projectRoot)].flatMap(([link, file]) =>
      asked.has(file) ? [[file, { file: link, line: 0 }]] : [],
    );
  }

  describe(file: string): UnusedFile {
    return { file, loc: getSourceLines(this.db, file).length, importedBy: this.importersOf(file) };
  }

  /** Files nothing loads. */
  get unusedFiles(): string[] {
    return this.judged.filter((file) => !this.reached.has(file));
  }

  readonly importersOf = (file: string): string[] => this.#graph.importersOf(file);

  /** Whether only tests need a file that is not one of them. */
  #isForTests(file: string): boolean {
    return this.reached.has(file) && !this.live.has(file) && !this.#entries.has(file) && !TEST_SUPPORT.test(file);
  }

  /** What only tests need, and exports only their own file needs. */
  halfUsed() {
    // What someone decided to keep is among these too.
    const unneeded = this.#withoutOpenMethods(this.#withoutUse()).filter((one) => !this.#isUsedUnseen(one));
    const ids = new Set(unneeded.map(({ symbolId }) => symbolId));
    const byTests = this.#usedByTests(unneeded);
    return {
      testOnlyFiles: this.judged.filter((file) => this.#isForTests(file)).map((file) => this.describe(file)),
      testOnlyDeclarations: unneeded
        .filter((one) => byTests.has(one.symbolId) && !one.runs && !this.#isIntended(one))
        .map(plain),
      needlessExports: this.#usedOnlyAtHome()
        .filter((one) => !ids.has(one.symbolId) && !this.isKept(one))
        .map(plain),
    };
  }

  /** Everything judged files in use declare that could be taken out, with the class of each method. */
  parts(): Part[] {
    const rows = this.#declarations;
    const ids = new Map(rows.map(({ symbol, symbolId }) => [symbol, symbolId]));
    return candidates(
      rows.filter(({ symbol, fileSymbol, callable }) => {
        const path = symbol.slice(fileSymbol.length);
        return TOP_LEVEL.test(path) || (callable && METHOD.test(path));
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
  staysUnused(part: Part, whole: Part | undefined, open: OpenFiles): boolean {
    if (whole && this.#hasOpenMethods(whole, open) && !this.#isPrivate(part)) return true;
    const fileSymbol = this.#fileSymbols.get(part.file)!;
    const row = { ...part, startChar: part.ranges[0]!.startChar, fileSymbol };
    const isExempt = part.classId === undefined ? this.#isLeftOut(row) : this.#isCalledUnseen(row);
    return isExempt || this.isKept(part, open);
  }

  /** Whether a file is there for more than what it declares, or something loads it by a call, which may stay. */
  isMoreThanItsParts(file: string): boolean {
    return (
      this.#entries.has(file) ||
      this.#loaders.has(file) ||
      this.#augmenting.has(file) ||
      this.#imports.some(
        (one) =>
          (one.file === file && one.form.startsWith('reexport')) ||
          (one.target === file && one.form.endsWith('require') && this.reached.has(one.file)),
      ) ||
      this.#runs.get(file) !== Runs.Nothing
    );
  }

  /** Files that add to what is there everywhere or to another module, by `declare global` or `declare module 'other'`. */
  get #augmenting(): ReadonlySet<string> {
    return (this.#augmentingOnce ??= new Set(
      this.#declarations.flatMap(({ file, symbol, fileSymbol }) =>
        ADDS_ELSEWHERE.test(symbol.slice(fileSymbol.length)) ? [file] : [],
      ),
    ));
  }
  #augmentingOnce?: ReadonlySet<string>;

  /** What making a value or a class runs, such as `register()`. */
  whatRuns({ file, ranges: [range] }: Part): string {
    const lines = getSourceLines(this.db, file).slice(range!.startLine, range!.endLine + 1);
    return whatRuns(lines.join('\n').slice(range!.startChar));
  }

  /** Whether someone who gets the class without naming it can call its methods. */
  #hasOpenMethods(whole: Candidate, open = this.open): boolean {
    return whole.runs === Runs.Decorated || this.#isUsedUnseen(whole, open);
  }

  /** Leaves out methods that whoever takes their class from outside the index can call. */
  #withoutOpenMethods(found: readonly Candidate[]): Candidate[] {
    const classOf = ({ file, symbol }: Candidate): string | undefined => {
      const home = this.#fileSymbols.get(file)!;
      const [, owner] = METHOD.exec(symbol.slice(home.length)) ?? [];
      return owner && home + owner;
    };
    const names = new Set(found.flatMap((one) => classOf(one) ?? []));
    const classes = candidates(this.#declarations.filter(({ symbol }) => names.has(symbol)));
    const open = new Set(classes.filter((one) => this.#hasOpenMethods(one)).map(({ symbol }) => symbol));
    return found.filter((one) => !open.has(classOf(one) ?? '') || this.#isPrivate(one));
  }

  #isPrivate({ file, startLine, symbol }: Candidate): boolean {
    return HARD_PRIVATE.test(symbol) || /^\s*private\b/.test(getSourceLines(this.db, file)[startLine] ?? '');
  }

  /** Whether something out of sight may use it, or its author said to keep it. */
  isKept(one: Candidate, open = this.open): boolean {
    return this.#isUsedUnseen(one, open) || this.#isIntended(one);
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
    const unneeded = this.#withoutUseFrom('c.document_id NOT IN outsiders');
    return candidates(this.#independent(unneeded, new Set(unneeded.map(({ symbol }) => symbol))));
  }

  /** Leaves out parts of something larger, and what is there for a reason other than being used by name. */
  #independent(rows: readonly DeclarationRow[], wholes: ReadonlySet<string>): DeclarationRow[] {
    return rows.filter((row) => {
      const path = row.symbol.slice(row.fileSymbol.length);
      if (TOP_LEVEL.test(path)) return !this.#isLeftOut(row);
      const [, owner] = METHOD.exec(path) ?? [];
      return owner !== undefined && row.callable && !wholes.has(row.fileSymbol + owner) && !this.#isCalledUnseen(row);
    });
  }

  /** Exported declarations only code of their own file needs. */
  #usedOnlyAtHome(): Candidate[] {
    return candidates(
      this.#withoutUseFrom('c.document_id != r.document_id').filter(
        (row) => row.exported && TOP_LEVEL.test(row.symbol.slice(row.fileSymbol.length)) && !this.#isInComment(row),
      ),
    );
  }

  /** Whether it is a `@typedef`. All of those are exported, without a way to keep one to its file. */
  #isInComment({ file, startLine }: DeclarationRow): boolean {
    return !TYPED_FILE.test(file) && /^\s*(?:\/\*\*|\*)/.test(getSourceLines(this.db, file)[startLine] ?? '');
  }

  /** Whether something the index does not show may use it. */
  #isUsedUnseen(one: Candidate, open = this.open): boolean {
    return this.isOpen(one, open) || (one.exported && this.#isTakenByName(one.file, one.name));
  }

  /** Whether its file or an export hands it to users outside the index. */
  isOpen(one: Candidate, open: OpenFiles): boolean {
    const { file, exported, byDefault, symbol, symbolId } = one;
    if (!exported) return false;
    if (open.files.has(file) || (byDefault && this.#loaders.has(file)) || this.#isTakenWithFolder(one)) return true;
    if (this.#isUsedElsewhere(file, symbol)) return true;
    return open.passOn(symbol, symbolId) || this.#loadedWhole.has(file);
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

  /**
   * Whether what loads the folder of its file takes it. That is what others in there are loaded for, or what some code
   * takes of a thing it does not know.
   */
  #isTakenWithFolder({ file, byDefault, symbol }: Candidate): boolean {
    const sought = this.#soughtInFolders.get(file);
    const name = nameOfExport(symbol);
    return sought !== undefined && (byDefault || sought.has(name) || this.#loose.has(name));
  }

  /** Names of the exports that there is no other reason for, for each file loaded with them. */
  get #soughtInFolders(): ReadonlyMap<string, ReadonlySet<string>> {
    if (this.#soughtOnce) return this.#soughtOnce;
    const names = new Map<string, string[]>();
    for (const { file, symbol, exported } of this.#declarations)
      if (exported && this.mentioned.has(file)) names.set(file, [...(names.get(file) ?? []), nameOfExport(symbol)]);
    const sought = new Map<string, Set<string>>();
    for (const { files } of this.#folderLoads) {
      const inFolder = files.flatMap((file) => names.get(file) ?? []);
      for (const file of files) sought.set(file, new Set([...(sought.get(file) ?? []), ...inFolder]));
    }
    return (this.#soughtOnce = sought);
  }
  #soughtOnce?: ReadonlyMap<string, ReadonlySet<string>>;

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

  /** Whether code in use needs what stands in for it on another platform. */
  #isUsedElsewhere(file: string, symbol: string): boolean {
    const twins = this.#platforms.twinsOf(file, symbol);
    return twins.length > 0 && this.#used(twins).size > 0;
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

  /** What judged files in use declare outside of anything else, and the methods of that. */
  get #declarations(): readonly DeclarationRow[] {
    return (this.#declarationsOnce ??= [...this.#readDeclarations()]);
  }
  #declarationsOnce?: readonly DeclarationRow[];

  /** A large project declares hundreds of thousands of things, most of them inside of others. */
  *#readDeclarations(): Generator<DeclarationRow> {
    const homes = new Map(
      this.judged.flatMap((file) =>
        this.live.has(file)
          ? [[this.#ids.get(file)!, { file, fileSymbol: this.#fileSymbols.get(file)! }] as const]
          : [],
      ),
    );
    for (const { document, ...row } of this.db.each<
      Omit<DeclarationRow, 'file' | 'fileSymbol' | 'callable'> & { document: number }
    >(
      `SELECT r.symbol_id AS symbolId, g.symbol, r.document_id AS document, r.start_line AS startLine,
              r.start_char AS startChar, r.end_line AS endLine, r.end_char AS endChar, r.exported, r.runs
         FROM defn_enclosing_ranges r JOIN global_symbols g ON g.id = r.symbol_id`,
    )) {
      const home = homes.get(document);
      if (!home) continue;
      const path = row.symbol.slice(home.fileSymbol.length);
      const callable = this.#withBody.has(row.symbolId);
      if (TOP_LEVEL.test(path) || (callable && METHOD.test(path)) || ADDS_ELSEWHERE.test(path))
        yield { ...row, ...home, callable };
    }
  }

  /** Functions and methods that are more than a signature. */
  get #withBody(): ReadonlySet<number> {
    return (this.#withBodyOnce ??= new Set(
      this.db.all<{ id: number }>('SELECT symbol_id AS id FROM functions WHERE symbol_id NOT NULL').map(({ id }) => id),
    ));
  }
  #withBodyOnce?: ReadonlySet<number>;

  /**
   * Declarations no document that meets the condition uses. `c` is a chunk of the document, `r` the range of the
   * declaration, and `outsiders` are the documents not in use.
   */
  #withoutUseFrom(condition: string): DeclarationRow[] {
    const outsiders = [...this.#ids].filter(([file]) => !this.live.has(file)).map(([, id]) => id);
    const wanted = new Set(
      this.db
        .all<{ id: number }>(
          `WITH outsiders(id) AS MATERIALIZED (SELECT value FROM json_each(?))
           SELECT r.symbol_id AS id FROM defn_enclosing_ranges r
            WHERE NOT EXISTS (SELECT 1 FROM mentions m JOIN chunks c ON c.id = m.chunk_id
                               WHERE m.symbol_id = r.symbol_id AND m.role = 0 AND ${condition})`,
          JSON.stringify(outsiders),
        )
        .map(({ id }) => id),
    );
    const rows = this.#declarations.filter(({ symbolId }) => wanted.has(symbolId));
    // `new Store()` names the constructor.
    const classes = rows.filter(({ symbol }) => symbol.endsWith('#'));
    const constructed = this.#used(classes.map(({ symbol }) => constructorOf(symbol)));
    return rows.filter(({ symbol }) => !constructed.has(constructorOf(symbol)));
  }

  /** The symbols among these that code in use needs. */
  #used(symbols: readonly string[]): Set<string> {
    const ids = this.db.symbolIds(symbols);
    const rows = this.db.all<{ id: number }>(
      `SELECT value AS id FROM json_each(?)
        WHERE EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = value AND m.role = 0)`,
      JSON.stringify([...ids.values()]),
    );
    const used = new Set(rows.map(({ id }) => id));
    return new Set([...ids].filter(([, id]) => used.has(id)).map(([symbol]) => symbol));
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
  #withReexported(open: Iterable<string>): Set<string> {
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
    return files.filter((file) => !offering.has(file) || this.#runs.get(file) === Runs.Something);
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

  /**
   * Whether something could call a method that does not name it: the language, a decorator, or code that knows it by
   * what it extends or implements, or as a member of that name of something else.
   */
  #isCalledUnseen({ symbol, symbolId, fileSymbol, runs }: Method): boolean {
    if (HARD_PRIVATE.test(symbol)) return false;
    const owner = METHOD.exec(symbol.slice(fileSymbol.length))![1]!;
    const name = METHOD_NAME.exec(symbol)?.[1];
    return (
      name === undefined ||
      CALLED_BY_LANGUAGE.has(name) ||
      this.#inherited.has(symbolId) ||
      !this.#classes.has(fileSymbol + owner) ||
      runs === Runs.Decorated ||
      this.#namedElsewhere(name, symbolId)
    );
  }

  /** Methods that stand for a member of an interface or a package, or may do. A method of the project can go too. */
  get #inherited(): ReadonlySet<number> {
    if (this.#inheritedOnce) return this.#inheritedOnce;
    const above = new Map<number, number[]>();
    const inherited = new Set<number>();
    for (const { member, base } of this.overrides) {
      if (this.#withBody.has(base)) above.set(base, [...(above.get(base) ?? []), member]);
      else inherited.add(member);
    }
    for (const base of inherited) for (const member of above.get(base) ?? []) inherited.add(member);
    return (this.#inheritedOnce = inherited);
  }
  #inheritedOnce?: ReadonlySet<number>;

  /** Which member stands for which of a base class or an interface. 0 is one the index has no name for. */
  get overrides(): readonly { member: number; base: number }[] {
    return (this.#overridesOnce ??= this.db.all('SELECT DISTINCT member_id AS member, base_id AS base FROM overrides'));
  }
  #overridesOnce?: readonly { member: number; base: number }[];

  /** Those among some methods that the text of the project names where the index cannot tell what is meant. */
  calledByName<T extends UnusedDeclaration>(methods: readonly T[]): T[] {
    const nameOf = ({ symbol }: T): string => (HARD_PRIVATE.test(symbol) ? '' : (METHOD_NAME.exec(symbol)?.[1] ?? ''));
    const unasked = new Set(methods.map(nameOf).filter((name) => name !== '' && !this.#asked.has(name)));
    const found = memberMentions(
      this.db.config.projectRoot,
      unasked,
      ({ file, line, column }) => this.#ids.has(file) && this.#explained(file).has(`${line}:${column}`),
    );
    for (const name of unasked) this.#asked.set(name, found.has(name));
    return methods.filter((one) => this.#asked.get(nameOf(one)));
  }
  readonly #asked = new Map<string, boolean>();

  /** Not functions that `new` is used with, whose bases the index does not know. */
  get #classes(): ReadonlySet<string> {
    return (this.#classesOnce ??= new Set(
      this.#declarations.flatMap(({ symbol }) => (symbol.endsWith('#') ? [symbol] : [])),
    ));
  }
  #classesOnce?: ReadonlySet<string>;

  /**
   * Whether the method could be called through something else of that name: another symbol that is needed, a member of
   * an unknown owner, or a member that a type only declares. A class passed as such a type has to have it.
   */
  #namedElsewhere(name: string, except: number): boolean {
    if (this.#loose.has(name)) return true;
    return this.db
      .all<{ id: number; symbol: string; used: number }>(
        `SELECT g.id, g.symbol, EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = g.id AND m.role = 0) AS used
           FROM global_symbols g WHERE g.display_name = ? COLLATE NOCASE AND g.id != ?`,
        name,
        except,
      )
      .some(({ id, symbol, used }) => used === 1 || (symbol.includes('#') && !this.#withBody.has(id)));
  }

  /** Names of members that code uses of something the index does not know. */
  get #loose(): ReadonlySet<string> {
    return (this.#looseOnce ??= looseNames(this.db));
  }
  #looseOnce?: ReadonlySet<string>;
}

const MODIFIERS = String.raw`^(?:(?:export|default|abstract|declare)\s+)*`;
const DECORATOR = new RegExp(String.raw`${MODIFIERS}(@[\w$.]+)`);
const CLASS = new RegExp(String.raw`${MODIFIERS}class\b`);
const CALL = String.raw`(new\s+)?(?!(?:if|for|while|switch|catch|function|return|typeof|void|await)\b)([\w$][\w$.]*)\s*(?:<[^()]*>)?[(\`]`;
const FIRST_CALL = new RegExp(String.raw`\b${CALL}`);
/** `static cache = make()` runs with the class, unlike what stands in its methods. */
const STATIC_CALL = new RegExp(String.raw`\bstatic\b[^=;{}()]*=\s*${CALL}`);

/** The first call in the source of a declaration, or the decorator in front of it. */
function whatRuns(source: string): string {
  const [, decorator] = DECORATOR.exec(source) ?? [];
  if (decorator) return decorator;
  const value = source.slice(source.search(/=(?![=>])/) + 1);
  const [, made = '', name] = (CLASS.test(source) ? STATIC_CALL.exec(source) : FIRST_CALL.exec(value)) ?? [];
  return name === undefined ? 'code' : `${made && 'new '}${name}()`;
}

/** What `Name#` can be declared as: a class, a constructor function, or a constant that holds a class. */
const waysToWrite = (owner: string): string[] => [owner, `${owner.slice(0, -1)}().`, `${owner.slice(0, -1)}.`];

const NAME = String.raw`(?:[\w$+-]+|\`[^\`]+\`)`;
/** `declare global` and `declare module 'other'` add to something else, and are not there to be used by name. */
const ADDS_ELSEWHERE = /^(?:global\/|`[^`]*`\/)/;
const TOP_LEVEL = new RegExp(String.raw`(?!${ADDS_ELSEWHERE.source})^${NAME}(?:\(\)\.|\.|#|/)$`);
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

const nameOfExport = (symbol: string): string => nameInFile(symbol).replace(/\W+$/, '');

const constructorOf = (symbol: string): string => `${symbol}\`<constructor>\`().`;

/** One entry per symbol, from its first declaration, with the lines of all of them counted. */
function candidates(rows: readonly DeclarationRow[]): Candidate[] {
  const found = new Map<number, Candidate>();
  for (const row of rows) {
    let one = found.get(row.symbolId);
    if (!one) found.set(row.symbolId, (one = new Candidate(row)));
    one.add(row);
  }
  for (const one of found.values()) {
    if (one.ranges.length === 1) continue;
    one.ranges.sort((left, right) => left.startLine - right.startLine || left.startChar - right.startChar);
    [one.startLine, one.endLine] = [one.ranges[0]!.startLine, one.ranges[0]!.endLine];
  }
  return [...found.values()];
}
