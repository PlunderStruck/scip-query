import ts from 'typescript';
import type { ScipDatabase } from '../../src/storage/db.js';
import { fileOccurrences } from '../../src/storage/scip-occurrences.js';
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
  const files = program
    .getSourceFiles()
    .filter((file) => !program.isSourceFileDefaultLibrary(file) && !file.fileName.includes('/node_modules/'));
  const engine = enginePlaces(
    db,
    files.map((file) => pathIn(file)),
  );
  const own = new Set<ts.SourceFile>(files);
  const placeOf = (node: ts.Node): string => {
    const file = node.getSourceFile();
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    return `${pathIn(file)}:${line}:${character}`;
  };
  const declaredAt = (symbol: ts.Symbol | undefined): string[] =>
    (symbol?.declarations ?? []).flatMap((declaration) => {
      if (!own.has(declaration.getSourceFile())) return [];
      // `{ [key: string]: … }` allows a name without declaring one.
      if (ts.isTypeLiteralNode(declaration) || ts.isIndexSignatureDeclaration(declaration)) return [];
      // `declare module 'package' { … }` adds to a module that is declared elsewhere.
      if (ts.isModuleDeclaration(declaration) && symbol?.declarations?.some(ts.isSourceFile)) return [];
      return ts.isSourceFile(declaration)
        ? pathIn(declaration)
        : placeOf(ts.getNameOfDeclaration(declaration) ?? declaration);
    });

  const result: Resolution = { compared: 0, disagreements: [] };
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isIdentifier(node) && !ts.isPrivateIdentifier(node)) return;
    const symbols = symbolsAt(checker, node);
    const compiler = [...new Set(symbols.flatMap(declaredAt))];
    const place = placeOf(node);
    if (compiler.includes(place)) return;
    const found = engine(place);
    if (compiler.length > 0) result.compared += 1;
    if (compiler.length === 0 && found.length === 0) return;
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

function symbolsAt(checker: ts.TypeChecker, node: ts.Identifier | ts.PrivateIdentifier): ts.Symbol[] {
  const { parent } = node;
  const symbols = [checker.getSymbolAtLocation(node)];
  // `{ name }` names a property and a value, `const { name } = it` a property and a variable.
  if (ts.isShorthandPropertyAssignment(parent)) symbols.push(checker.getShorthandAssignmentValueSymbol(parent));
  if (ts.isBindingElement(parent) && !parent.propertyName && ts.isObjectBindingPattern(parent.parent))
    symbols.push(checker.getTypeAtLocation(parent.parent).getProperty(node.text));
  return symbols.flatMap((symbol) => {
    if (!symbol) return [];
    return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  });
}

/** For a place in the source, where the engine says the names there are declared. */
function enginePlaces(db: ScipDatabase, files: readonly string[]): (place: string) => string[] {
  const declared = new Map<string, string[]>();
  const used = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string): void => {
    map.set(key, [...(map.get(key) ?? []), value]);
  };
  for (const file of files)
    for (const { symbol, startLine, startChar, definition } of fileOccurrences(db, file) ?? []) {
      const name = symbol.startsWith('local ') ? `${file} ${symbol}` : symbol;
      const place = `${file}:${startLine}:${startChar}`;
      if (definition) add(declared, name, symbol.endsWith('/') && startLine + startChar === 0 ? file : place);
      else add(used, place, name);
    }
  // `new Store()` names the constructor for the engine and the class for the compiler.
  const placesOf = (name: string): string[] => declared.get(name.replace(/`<constructor>`\(\)\.$/, '')) ?? [];
  return (place) => [...new Set((used.get(place) ?? []).flatMap(placesOf))];
}
