import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { pathPerLine, runEngineCommand } from '../../src/platform/engine.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { fileOccurrences, type ScipOccurrence } from '../../src/storage/scip-occurrences.js';
import { pathIn as pathInMemory } from './compiler.js';

/** One name about which the engine and the compiler do not agree. */
export interface Disagreement {
  /** `missed`: the engine says nothing. `wrong`: it names another declaration. `invented`: the compiler knows none. */
  kind: 'missed' | 'wrong' | 'invented';
  place: string;
  name: string;
  compiler: readonly string[];
  engine: readonly string[];
}

export interface Resolution {
  /** Names of project declarations that were compared, declarations themselves left out. */
  compared: number;
  disagreements: Disagreement[];
}

/** Compares what every name in the project stands for, as the places where it is declared. */
export function compareResolution(
  db: ScipDatabase,
  program: ts.Program,
  pathIn: (file: ts.SourceFile) => string = pathInMemory,
  chosen: (path: string) => boolean = () => true,
): Resolution {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((file) => isOwnFile(program, file));
  const engine = enginePlaces(
    db,
    files.map((file) => pathIn(file)),
  );
  const own = new Set<ts.SourceFile>(files);
  const declaredAt = (symbol: Meaning | undefined): string[] =>
    (symbol?.declarations ?? []).flatMap((declaration) => {
      if (!own.has(declaration.getSourceFile())) return [];
      // `{ [key: string]: … }` allows a name without declaring one.
      if (ts.isTypeLiteralNode(declaration) || ts.isIndexSignatureDeclaration(declaration)) return [];
      // `declare module 'package' { … }` adds to a module that is declared elsewhere.
      if (ts.isModuleDeclaration(declaration) && symbol?.declarations?.some(ts.isSourceFile)) return [];
      if (ts.isSourceFile(declaration)) return [pathIn(declaration)];
      // The keys of data files are not declarations.
      if (declaration.getSourceFile().fileName.endsWith('.json')) return [];
      // `module.exports = value` stands for the file as well as for the value.
      if (
        ts.isBinaryExpression(declaration) &&
        ts.isPropertyAccessExpression(declaration.left) &&
        declaration.left.name.text === 'exports'
      )
        return [
          pathIn(declaration.getSourceFile()),
          placeOf(declaration.left.name, pathIn),
          ...(isNamedExpression(declaration.right) ? [placeOf(declaration.right.name, pathIn)] : []),
        ];
      return [placeOf(ts.getNameOfDeclaration(declaration) ?? declaration, pathIn)];
    });

  const result: Resolution = { compared: 0, disagreements: [] };
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (isJavaScript(node))
      for (const comment of ts.getJSDocCommentsAndTags(node)) if (comment.parent === node) visit(comment);
    if (!ts.isIdentifier(node) && !ts.isPrivateIdentifier(node)) return;
    if (isWordOfTag(node) || isWordOfCommonJs(node)) return;
    const symbols = symbolsAt(checker, node);
    const compiler = [...new Set(symbols.flatMap(declaredAt))];
    const place = placeOf(node, pathIn);
    if (compiler.includes(place)) return;
    const found = engine(place).flat();
    if (compiler.length > 0) result.compared += 1;
    if (compiler.length === 0 && (found.length === 0 || isKnownByType(checker, node))) return;
    if (compiler.some((one) => found.includes(one))) return;
    const kind = compiler.length === 0 ? 'invented' : found.length === 0 ? 'missed' : 'wrong';
    result.disagreements.push({ kind, place, name: node.text, compiler, engine: found });
  };
  for (const file of files) {
    if (!chosen(pathIn(file))) continue;
    // Some answers depend on what the compiler was asked before. After checking a file they are what an editor shows.
    program.getSemanticDiagnostics(file);
    visit(file);
  }
  return result;
}

export const isOwnFile = (program: ts.Program, file: ts.SourceFile): boolean =>
  !program.isSourceFileDefaultLibrary(file) && !file.fileName.includes('/node_modules/');

export function placeOf(node: ts.Node, pathIn: (file: ts.SourceFile) => string): string {
  const file = node.getSourceFile();
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
  return `${pathIn(file)}:${line}:${character}`;
}

/** How the engine came to the answers in question, for a failure on a machine that nobody can look into. */
export async function engineReasons(db: ScipDatabase, about: readonly Disagreement[]): Promise<string> {
  const { projectRoot } = db.config;
  const paths = db.all<{ path: string }>('SELECT relative_path AS path FROM documents').map(({ path }) => path);
  const imports = db.all(
    `SELECT d.relative_path AS file, i.specifier, i.leads, t.relative_path AS target
       FROM imports i JOIN documents d ON d.id = i.document_id LEFT JOIN documents t ON t.symbol_id = i.target_id
      WHERE d.relative_path IN (SELECT value FROM json_each(?))`,
    JSON.stringify(about.map(({ place }) => place.split(':')[0])),
  );
  const folder = mkdtempSync(join(tmpdir(), 'scip-query-reasons-'));
  try {
    const list = join(folder, 'files.txt');
    writeFileSync(list, pathPerLine(paths.filter((path) => !path.includes('node_modules/'))));
    process.env['LIBS'] = dirname(createRequire(import.meta.url).resolve('typescript'));
    const places = about.slice(0, 5).map(({ place }) => place);
    const told = await runEngineCommand(['look', 'explain', projectRoot, list, ...places]);
    return `${JSON.stringify(imports, null, 2)}\n${paths.join('\n')}\n${told}`;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A symbol, or the part of one that a place means. */
type Meaning = Pick<ts.Symbol, 'declarations'>;

function symbolsAt(checker: ts.TypeChecker, node: ts.Identifier | ts.PrivateIdentifier): Meaning[] {
  const { parent } = node;
  const symbols = [checker.getSymbolAtLocation(node)];
  // `{ name }` names a property and a value, `const { name } = it` a property and a variable.
  if (ts.isShorthandPropertyAssignment(parent)) symbols.push(checker.getShorthandAssignmentValueSymbol(parent));
  if (ts.isBindingElement(parent) && !parent.propertyName && ts.isObjectBindingPattern(parent.parent))
    symbols.push(checker.getTypeAtLocation(parent.parent).getProperty(node.text));
  return symbols.flatMap((symbol) => {
    if (!symbol) return [];
    const own = ownPart(symbol, node);
    if (own) return own;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return isJavaScript(node) ? handedOut(checker, target) : target;
  });
}

/**
 * A file can import a type and declare a value of the same name, or the other way around. The compiler has one symbol
 * for both. Gives the declarations of the file where a place means those.
 */
function ownPart({ flags, declarations = [] }: ts.Symbol, node: ts.Node): Meaning | undefined {
  if (!(flags & ts.SymbolFlags.Alias)) return undefined;
  const own = declarations.filter((one) => !isImported(one));
  if (own.length === 0 || own.length === declarations.length || isImported(node.parent)) return undefined;
  const isType = ts.isPartOfTypeNode(node) && !(ts.isQualifiedName(node.parent) && node.parent.left === node);
  const wanted = isType ? ts.SymbolFlags.Type : ts.SymbolFlags.Value | ts.SymbolFlags.Namespace;
  return flags & wanted || own.some((one) => ts.getNameOfDeclaration(one) === node) ? { declarations: own } : undefined;
}
const isImported = (node: ts.Node): boolean =>
  ts.isImportSpecifier(node) ||
  ts.isImportClause(node) ||
  ts.isNamespaceImport(node) ||
  ts.isImportEqualsDeclaration(node);

/** In `const Name = class { … }` the compiler knows the type that a comment means by `Name`, but not what the word stands for. */
const isKnownByType = (checker: ts.TypeChecker, { parent }: ts.Node): boolean => {
  const whole = ts.isQualifiedName(parent) ? parent.parent : parent;
  return (
    isJavaScript(whole) &&
    ts.isTypeReferenceNode(whole) &&
    (checker.getTypeAtLocation(whole).flags & ts.TypeFlags.Any) === 0
  );
};

/** `function name() {}` and `class Name {}` where a value stands. */
const isNamedExpression = (node: ts.Expression): node is ts.FunctionExpression & { name: ts.Identifier } =>
  (ts.isFunctionExpression(node) || ts.isClassExpression(node)) && node.name !== undefined;

/** `@param`, and the parameter it is about, as in `@returns {value is T}` as well: the compiler does not say which. */
const isWordOfTag = ({ parent, flags }: ts.Node): boolean =>
  (ts.isTypePredicateNode(parent) && (flags & ts.NodeFlags.JSDoc) !== 0) ||
  (parent.kind >= ts.SyntaxKind.FirstJSDocTagNode &&
    parent.kind <= ts.SyntaxKind.LastJSDocTagNode &&
    !(ts.isJSDocTypedefTag(parent) || ts.isJSDocCallbackTag(parent)));

const isJavaScript = (node: ts.Node): boolean => /\.[cm]?jsx?$/.test(node.getSourceFile().fileName);

/** The `module` and `exports` of `module.exports` and `exports.name` stand for nothing that is declared. */
const isWordOfCommonJs = (node: ts.Identifier | ts.PrivateIdentifier): boolean =>
  isJavaScript(node) &&
  ts.isPropertyAccessExpression(node.parent) &&
  (node.text === 'exports' || (node.text === 'module' && node.parent.name.text === 'exports'));

/** With what `module.exports = name` and `module.exports = { name }` hand out, for whom the compiler only names the place where they do. */
function handedOut(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol[] {
  const all = [symbol];
  const add = (next: ts.Symbol | undefined): void => {
    if (!next) return;
    const target = next.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(next) : next;
    if (!all.includes(target)) all.push(target);
  };
  for (const one of all) {
    if (all.length > 8) break;
    add(one.exports?.get(ts.InternalSymbolName.ExportEquals));
    for (const declaration of one.declarations ?? [])
      add(
        ts.isShorthandPropertyAssignment(declaration)
          ? checker.getShorthandAssignmentValueSymbol(declaration)
          : handedValue(checker, declaration),
      );
  }
  return all;
}

function handedValue(checker: ts.TypeChecker, declaration: ts.Declaration): ts.Symbol | undefined {
  let value: ts.Node = declaration;
  if (ts.isPropertyAccessExpression(value)) value = value.parent;
  // `const name = exports.name = …`
  const { parent } = value;
  if (ts.isBinaryExpression(value) && ts.isVariableDeclaration(parent)) return checker.getSymbolAtLocation(parent.name);
  while (ts.isBinaryExpression(value)) value = value.right;
  if (ts.isPropertyAssignment(value)) value = value.initializer;
  if (ts.isCallExpression(value) && value.expression.getText() === 'require')
    return checker.getSymbolAtLocation(value.arguments[0]!);
  return ts.isIdentifier(value) ? checker.getSymbolAtLocation(value) : undefined;
}

/** For a place in the source, where each symbol is declared that the engine found there. */
export function enginePlaces(
  db: ScipDatabase,
  files: readonly string[],
  chosen: (use: ScipOccurrence) => boolean = () => true,
): (place: string) => string[][] {
  const declared = new Map<string, string[]>();
  const used = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string): void => {
    map.set(key, [...(map.get(key) ?? []), value]);
  };
  for (const file of files)
    for (const occurrence of fileOccurrences(db, file) ?? []) {
      const { symbol, startLine, startChar, definition } = occurrence;
      const name = symbol.startsWith('local ') ? `${file} ${symbol}` : symbol;
      const place = `${file}:${startLine}:${startChar}`;
      if (definition) add(declared, name, symbol.endsWith('/') && startLine + startChar === 0 ? file : place);
      else if (chosen(occurrence)) add(used, place, name);
    }
  // `new Store()` names the constructor for the engine and the class for the compiler.
  const placesOf = (name: string): string[] => declared.get(name.replace(/`<constructor>`\(\)\.$/, '')) ?? [];
  return (place) => [...new Set(used.get(place) ?? [])].map(placesOf);
}
