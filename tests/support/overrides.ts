import ts from 'typescript';
import type { ScipDatabase } from '../../src/storage/db.js';
import { fileOccurrences } from '../../src/storage/scip-occurrences.js';
import { pathIn as pathInMemory } from './compiler.js';

export interface Overrides {
  /** How many pairs of a member and what it stands for the compiler knows. */
  compared: number;
  /** `src/base.ts:3 <- src/derived.ts:7` pairs only one of them knows. */
  missed: string[];
  invented: string[];
}

/** Compares which members of classes and interfaces stand for one of a base class or an interface. */
export function compareOverrides(
  db: ScipDatabase,
  program: ts.Program,
  pathIn: (file: ts.SourceFile) => string = pathInMemory,
  chosen: (path: string) => boolean = () => true,
): Overrides {
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter((file) => !program.isSourceFileDefaultLibrary(file) && !file.fileName.includes('/node_modules/'));
  const own = new Set(files);
  const { linesOf, isNamed } = declaredLines(
    db,
    files.map((file) => pathIn(file)),
  );
  const placeOf = (declaration: ts.Declaration): string => {
    const file = declaration.getSourceFile();
    const name = ts.getNameOfDeclaration(declaration) ?? declaration;
    return `${pathIn(file)}:${file.getLineAndCharacterOfPosition(name.getStart(file)).line}`;
  };
  const known = (symbol: ts.Symbol | undefined): string[] =>
    (symbol?.declarations ?? [])
      .filter((one) => own.has(one.getSourceFile()) && !one.getSourceFile().fileName.endsWith('.json'))
      .map(placeOf);

  const above = new Map<string, Set<string>>();
  const add = (base: ts.Symbol | undefined, members: readonly string[]): void => {
    for (const member of members)
      above.set(member, new Set([...(above.get(member) ?? []), ...known(base).filter((one) => one !== member)]));
  };
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isClassLike(node) && !ts.isInterfaceDeclaration(node)) return;
    const clauses = node.heritageClauses ?? [];
    const members = ownMembers(node);
    for (const { token, types } of clauses)
      for (const type of types) {
        const base = checker.getTypeAtLocation(type);
        for (const [name, declarations] of members)
          for (const one of declaredIn(checker, base, name)) add(one, declarations.map(placeOf));
        if (
          token !== ts.SyntaxKind.ImplementsKeyword ||
          !clauses.some((one) => one !== undefined && one.token !== token)
        )
          continue;
        for (const promised of base.getProperties())
          if (!members.has(promised.name))
            for (const one of declaredIn(checker, base, promised.name))
              add(one, known(checker.getTypeAtLocation(node).getProperty(promised.name)));
      }
  };
  for (const file of files) {
    if (!chosen(pathIn(file)) || !/\.[cm]?tsx?$/.test(file.fileName)) continue;
    program.getSemanticDiagnostics(file);
    visit(file);
  }

  /** What is declared inside functions has no name in the index, which goes on to what it stands for itself. */
  const namedAbove = (member: string, depth = 0): string[] =>
    [...(above.get(member) ?? [])].flatMap((base) =>
      isNamed(base) ? [base] : depth < 32 ? namedAbove(base, depth + 1) : [],
    );
  const compiler = new Set(
    [...above.keys()].flatMap((member) => namedAbove(member).map((base) => `${base} <- ${member}`)),
  );

  const engine = new Set<string>();
  for (const row of db.all<{ base: string; member: string | null; file: string; line: number }>(
    `SELECT b.symbol AS base, m.symbol AS member, d.relative_path AS file, o.line FROM overrides o
       JOIN global_symbols b ON b.id = o.base_id LEFT JOIN global_symbols m ON m.id = o.member_id
       JOIN documents d ON d.id = o.document_id`,
  )) {
    if (!chosen(row.file) || !/\.[cm]?tsx?$/.test(row.file)) continue;
    const members = row.member === null ? [`${row.file}:${row.line}`] : linesOf(row.member);
    for (const base of linesOf(row.base))
      for (const member of members) if (base !== member) engine.add(`${base} <- ${member}`);
  }
  return {
    compared: compiler.size,
    missed: [...compiler].filter((pair) => !engine.has(pair)),
    invented: [...engine].filter((pair) => !compiler.has(pair)),
  };
}

/** The nearest declarations of a member in every line of descent, where using it would settle for the first. */
function declaredIn(checker: ts.TypeChecker, type: ts.Type, name: string): ts.Symbol[] {
  if (type.isIntersection()) return type.types.flatMap((part) => declaredIn(checker, part, name));
  const { target = type } = type as ts.TypeReference;
  const bases = target.isClassOrInterface() ? checker.getBaseTypes(target) : [];
  const own = target.symbol?.members?.get(name as ts.__String);
  if (bases.length > 1 && !own) return bases.flatMap((base) => declaredIn(checker, base, name));
  return [type.getProperty(name) ?? []].flat();
}

/** What a class or interface declares under a plain name, statics and private names left out. */
function ownMembers(node: ts.ClassLikeDeclaration | ts.InterfaceDeclaration): Map<string, ts.Declaration[]> {
  const found = new Map<string, ts.Declaration[]>();
  const add = (declaration: ts.Declaration, name: ts.Node | undefined): void => {
    if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))) return;
    if (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Static) return;
    found.set(name.text, [...(found.get(name.text) ?? []), declaration]);
  };
  for (const member of node.members) {
    add(member, member.name);
    if (ts.isConstructorDeclaration(member))
      for (const parameter of member.parameters)
        if (ts.isParameterPropertyDeclaration(parameter, member)) add(parameter, parameter.name);
  }
  return found;
}

function declaredLines(
  db: ScipDatabase,
  files: readonly string[],
): { linesOf: (symbol: string) => string[]; isNamed: (place: string) => boolean } {
  const places = new Map<string, string[]>();
  for (const file of files)
    for (const { symbol, startLine, definition } of fileOccurrences(db, file) ?? [])
      if (definition && !symbol.startsWith('local '))
        places.set(symbol, [...(places.get(symbol) ?? []), `${file}:${startLine}`]);
  const named = new Set([...places.values()].flat());
  return { linesOf: (symbol) => places.get(symbol) ?? [], isNamed: (place) => named.has(place) };
}
