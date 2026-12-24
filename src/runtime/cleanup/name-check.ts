/**
 * Asks the TypeScript compiler whether edited source still names something that
 * is gone. The compiler reads the edits in place of the files, so nothing is
 * written, and it follows only what names depend on, which takes seconds where
 * a full type check of a large project takes minutes.
 */
import { dirname, join, relative } from 'node:path';
import type TypeScript from 'typescript';
import { loadTypeScript, ts } from '../../source/typescript.js';
import type { FileEdits } from './kept-loads.js';

/** A place that still needs a removed name, or a removed file by its module path. */
export interface DanglingName {
  file: string;
  /** Zero-based. */
  line: number;
  name: string;
}

/** `files` are the TypeScript and JavaScript files to look at, relative to the root; `gone` the removed names. */
export function danglingNames(
  root: string,
  edits: FileEdits,
  files: readonly string[],
  gone: ReadonlySet<string>,
): DanglingName[] {
  loadTypeScript();
  const kept = files.filter((file) => edits.get(file) !== null);
  return [...byConfig(root, kept)].flatMap(([config, members]) => {
    const options = readOptions(config);
    const found = new NameCheck(root, edits, members, gone, options).run();
    if (found.length === 0) return [];
    // `describe` in a test comes from a package the compiler does not load here, whatever else had that name.
    const suspects = [...new Set(found.map(({ file }) => file))];
    const before = new Set(new NameCheck(root, new Map(), suspects, gone, options).run().map(nameAndFile));
    return found.filter((one) => !before.has(nameAndFile(one)));
  });
}

/** The compiler writes paths with `/` on Windows too. */
const slashed = (path: string): string => path.replaceAll('\\', '/');

const nameAndFile = ({ file, name }: DanglingName): string => `${name}\n${file}`;

/** Files grouped by the closest tsconfig.json, or jsconfig.json, above them. */
function byConfig(root: string, files: readonly string[]): Map<string | null, string[]> {
  const configs = new Map<string, string | null>();
  const configOf = (folder: string): string | null => {
    const known = configs.get(folder);
    if (known !== undefined) return known;
    const own = ['tsconfig.json', 'jsconfig.json'].map((name) => join(root, folder, name)).find(ts.sys.fileExists);
    const nearest = own ?? (folder === '.' ? null : configOf(dirname(folder)));
    configs.set(folder, nearest);
    return nearest;
  };
  const groups = new Map<string | null, string[]>();
  for (const file of files) {
    const config = configOf(dirname(file));
    const group = groups.get(config);
    if (group) group.push(file);
    else groups.set(config, [file]);
  }
  return groups;
}

function readOptions(config: string | null): TypeScript.CompilerOptions {
  // The files a project lists do not matter, and finding them takes long.
  const host = { ...ts.sys, readDirectory: () => [], onUnRecoverableConfigFileDiagnostic: () => undefined };
  const own = config ? ts.getParsedCommandLineOfConfigFile(config, {}, host)?.options : undefined;
  return {
    ...(own ?? { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }),
    allowJs: true,
    noEmit: true,
    types: [],
    composite: false,
    incremental: false,
    tsBuildInfoFile: undefined,
  };
}

class NameCheck {
  readonly #roots: ReadonlySet<string>;
  readonly #edited: ReadonlyMap<string, string | null>;
  readonly #dangling: DanglingName[] = [];

  constructor(
    private readonly root: string,
    edits: FileEdits,
    files: readonly string[],
    private readonly gone: ReadonlySet<string>,
    private readonly options: TypeScript.CompilerOptions,
  ) {
    this.#roots = new Set(files.map((file) => slashed(join(root, file))));
    this.#edited = new Map([...edits].map(([file, text]) => [slashed(join(root, file)), text]));
  }

  run(): DanglingName[] {
    const program = ts.createProgram({ rootNames: [...this.#roots], options: this.options, host: this.#host() });
    const checker = program.getTypeChecker();
    for (const file of this.#roots) {
      const source = program.getSourceFile(file);
      if (!source) continue;
      const loadsModules = /\bimport\s*\*|\bimport\s*\(|\brequire\s*\(|\bexports\b/.test(source.text);
      const visit = (node: TypeScript.Node): void => {
        if (ts.isIdentifier(node) && this.gone.has(node.text) && dangles(checker, node, loadsModules))
          this.#report(source, node, node.text);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    return this.#dangling;
  }

  #report(source: TypeScript.SourceFile, node: TypeScript.Node, name: string): void {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    this.#dangling.push({ file: slashed(relative(this.root, source.fileName)), line, name });
  }

  #host(): TypeScript.CompilerHost {
    const host = ts.createCompilerHost(this.options, true);
    const { getSourceFile } = host;
    const cache = ts.createModuleResolutionCache(this.root, (path) => path, this.options);
    host.getSourceFile = (path, ...rest) => {
      const text = this.#edited.get(path);
      if (text === undefined) return getSourceFile.call(host, path, ...rest);
      return text === null ? undefined : ts.createSourceFile(path, text, rest[0], true);
    };
    host.resolveModuleNameLiterals = (literals, file, redirected, options, source) =>
      literals.map((literal) => {
        if (!this.#roots.has(file) && !passesOn(source, literal)) return { resolvedModule: undefined };
        const mode = ts.getModeForUsageLocation(source, literal, options);
        const { resolvedModule } = ts.resolveModuleName(literal.text, file, options, ts.sys, cache, redirected, mode);
        if (!resolvedModule || resolvedModule.isExternalLibraryImport) return { resolvedModule: undefined };
        if (this.#edited.get(resolvedModule.resolvedFileName) !== null) return { resolvedModule };
        if (this.#roots.has(file)) this.#report(source, literal, literal.text);
        return { resolvedModule: undefined };
      });
    return host;
  }
}

/** Whether a module's exports can depend on this import of it. */
function passesOn(source: TypeScript.SourceFile, literal: TypeScript.StringLiteralLike): boolean {
  if (literal.parent && ts.isExportDeclaration(literal.parent)) return true;
  return source.statements.some(
    (statement) =>
      ts.isExportAssignment(statement) || (ts.isExportDeclaration(statement) && !statement.moduleSpecifier),
  );
}

function dangles(checker: TypeScript.TypeChecker, node: TypeScript.Identifier, loadsModules: boolean): boolean {
  const { parent } = node;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent))
    return (
      node === (parent.propertyName ?? parent.name) && isMissing(checker, checker.getSymbolAtLocation(parent.name))
    );
  if (ts.isPropertyAccessExpression(parent) && parent.name === node)
    return loadsModules && lacks(checker, checker.getTypeAtLocation(parent.expression), node.text);
  if (
    ts.isBindingElement(parent) &&
    ts.isObjectBindingPattern(parent.parent) &&
    node === (parent.propertyName ?? parent.name)
  )
    return loadsModules && lacks(checker, checker.getTypeAtLocation(parent.parent), node.text);
  if (ts.isQualifiedName(parent) && parent.right === node)
    return !checker.getSymbolAtLocation(node) && isModule(checker, parent.left);
  if (ts.isShorthandPropertyAssignment(parent)) return !checker.getShorthandAssignmentValueSymbol(parent);
  if (isNameOfItsParent(node) || isElementName(node)) return false;
  return isMissing(checker, checker.getSymbolAtLocation(node));
}

function isMissing(checker: TypeScript.TypeChecker, symbol: TypeScript.Symbol | undefined): boolean {
  if (!symbol) return true;
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0 && checker.getAliasedSymbol(symbol).escapedName === '__unknown';
}

const MODULE = () => ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule;

const lacks = (checker: TypeScript.TypeChecker, type: TypeScript.Type, name: string): boolean =>
  type.symbol !== undefined && (type.symbol.flags & MODULE()) !== 0 && !checker.getPropertyOfType(type, name);

function isModule(checker: TypeScript.TypeChecker, node: TypeScript.EntityName): boolean {
  const symbol = checker.getSymbolAtLocation(node);
  const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return target !== undefined && (target.flags & MODULE()) !== 0;
}

/** `label` in `<label>`. */
const isElementName = (node: TypeScript.Identifier): boolean =>
  (ts.isJsxOpeningLikeElement(node.parent) || ts.isJsxClosingElement(node.parent)) && /^[a-z]/.test(node.text);

/** Names of declarations, members, labels and attributes, which stand for themselves. */
const isNameOfItsParent = (node: TypeScript.Identifier): boolean =>
  (node.parent as { name?: TypeScript.Node }).name === node ||
  (node.parent as { propertyName?: TypeScript.Node }).propertyName === node ||
  (node.parent as { label?: TypeScript.Node }).label === node ||
  ts.isImportClause(node.parent) ||
  ts.isNamespaceExport(node.parent);
