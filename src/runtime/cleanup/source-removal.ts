/** Takes declarations out of TypeScript and JavaScript source, along with the import and export names that go with them. */
import type TypeScript from 'typescript';
import type { SourceRange } from '../../queries/cleanup/unused.js';
import { ts } from '../../source/typescript.js';
import { bareLoads, pathsLoadedBare } from './module-loads.js';
import { loadingStatements, parse, requiredPath } from './module-syntax.js';
import { usedNames } from './used-names.js';

interface SourceCuts {
  declarations: readonly SourceRange[];
  /** Zero-based places in import and export lists that name something removed. */
  names: ReadonlyArray<{ line: number; char: number }>;
  /** Module paths, as written, that lead to removed files. */
  modules: ReadonlySet<string>;
  /** Module paths, as written, that go on being loaded when the statement that does it goes. */
  loads: ReadonlySet<string>;
}

/** A piece of the source, and what takes its place. */
type Span = readonly [from: number, to: number, instead?: string];

/** The remaining source, and whether it is only an empty shell. */
export function withoutCuts(file: string, text: string, cuts: SourceCuts): { rest: string; isEmpty: boolean } {
  const source = parse(file, text);
  const doomed = doomedNodes(source, cuts);
  if (doomed.size === 0) return { rest: text, isEmpty: false };

  const trimmed = remove(source, doomed, cuts.loads);
  const rest = parse(file, trimmed);
  const [before, after] = [source, rest].map((one) => new Set([...usedNames(one), ...ownNames(one)]));
  const idle = importedNames(rest).filter(({ name }) => before!.has(name) && !after!.has(name));
  const placed = new Set(cuts.loads.size === 0 ? [] : pathsLoadedBare(file, trimmed));
  const loads = new Set([...cuts.loads].filter((path) => !placed.has(path)));
  const result = idle.length === 0 ? trimmed : remove(rest, new Set(idle.map(({ node }) => node)), loads);
  return { rest: result, isEmpty: !DECLARES_TYPE.test(result) && parse(file, result).statements.every(isShell) };
}

/** Names of its own that an import of a type may share, which then stands behind them. */
const ownNames = (source: TypeScript.SourceFile): string[] =>
  source.statements.flatMap((statement) => {
    const named = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.filter((one) => requiredPath(one) === undefined)
      : [statement];
    return named.flatMap(({ name }: { name?: TypeScript.Node }) => (name && ts.isIdentifier(name) ? [name.text] : []));
  });

function doomedNodes(source: TypeScript.SourceFile, { declarations, names, modules }: SourceCuts) {
  const found = [
    ...declarations.flatMap((range) => declarationsAt(source, range)),
    ...names.map(({ line, char }) => listedNameAt(source, positionOf(source, line, char))),
    ...loadingStatements(source).flatMap(({ path, node }) => (modules.has(path) ? [node] : [])),
  ];
  return new Set(found.filter((node) => node !== undefined));
}

/** The source of a file that is only there to load some others. */
export const onlyLoading = (file: string, text: string, paths: ReadonlySet<string>): string =>
  `${[...new Set(parse(file, text).statements.flatMap((statement) => bareLoads(statement, paths)))].join('\n')}\n`;

/** What the imports of a file called things, for those that an edit took out. */
export function lostImports(file: string, before: string, after: string): string[] {
  const kept = new Set(importedNames(parse(file, after)).map(({ name }) => name));
  return importedNames(parse(file, before)).flatMap(({ name }) => (kept.has(name) ? [] : [name]));
}

/** Other files can use a type from a comment. */
const DECLARES_TYPE = /^\s*(?:\/\*\*|\*).*@(?:typedef|callback)\b/m;

/** Statements that do nothing on their own: `'use client'`, `export {}`, `module.exports = {}`. */
const isShell = (statement: TypeScript.Statement): boolean =>
  (ts.isExpressionStatement(statement) &&
    (ts.isStringLiteral(statement.expression) || handedOut(statement)?.properties.length === 0)) ||
  (ts.isExportDeclaration(statement) &&
    !statement.moduleSpecifier &&
    statement.exportClause !== undefined &&
    ts.isNamedExports(statement.exportClause) &&
    statement.exportClause.elements.length === 0);

function positionOf(source: TypeScript.SourceFile, line: number, char: number): number {
  const lines = source.getLineStarts();
  return line < lines.length ? lines[line]! + char : source.end;
}

/**
 * The outermost statement, member or list element that starts where the declaration does and ends with it, or the row
 * of them that overloads are.
 */
function declarationsAt(source: TypeScript.SourceFile, range: SourceRange): TypeScript.Node[] {
  const start = positionOf(source, range.startLine, range.startChar);
  const end = positionOf(source, range.endLine, range.endChar);
  const search = (node: TypeScript.Node): TypeScript.Node[] | undefined => {
    if (node.pos > start || node.end < end) return undefined;
    if (isRemovable(node) && node.getStart(source) === start) return [node];
    const row: TypeScript.Node[] = [];
    ts.forEachChild(node, (child) => {
      if (isRemovable(child) && child.getStart(source) >= start && child.end <= end) row.push(child);
    });
    return row[0]?.getStart(source) === start ? row : ts.forEachChild(node, search);
  };
  return search(source) ?? [];
}

const isRemovable = (node: TypeScript.Node): boolean =>
  ts.isStatement(node) ||
  ts.isClassElement(node) ||
  ts.isVariableDeclaration(node) ||
  ts.isBindingElement(node) ||
  ts.isObjectLiteralElementLike(node);

/** The element of an import or export list at a position. */
function listedNameAt(source: TypeScript.SourceFile, position: number): TypeScript.Node | undefined {
  const search = (node: TypeScript.Node): TypeScript.Node | undefined => {
    if (position < node.pos || position >= node.end) return undefined;
    if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node) || ts.isNamespaceImport(node)) return node;
    if (ts.isImportClause(node) && node.name && position < node.name.end) return node.name;
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) return node;
    if (ts.isVariableDeclaration(node) && requiredPath(node) !== undefined && ts.isIdentifier(node.name)) return node;
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) return node;
    if (ts.isShorthandPropertyAssignment(node)) return node;
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer)) return node;
    if (ts.isExpressionStatement(node) && ts.isIdentifier(assigned(node))) return node;
    return ts.forEachChild(node, search);
  };
  return search(source);
}

/** What `a = b = value` gives to all of them. */
function assigned(statement: TypeScript.ExpressionStatement): TypeScript.Expression {
  let value = statement.expression;
  while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) value = value.right;
  return value;
}

/** The object of `module.exports = { … }`. */
function handedOut(statement: TypeScript.ExpressionStatement): TypeScript.ObjectLiteralExpression | undefined {
  const value = assigned(statement);
  const isExports = /^(?:exports\s*=\s*)?module\s*\.\s*exports\s*=[^=]/.test(statement.getText());
  return isExports && ts.isObjectLiteralExpression(value) ? value : undefined;
}

function importedNames(source: TypeScript.SourceFile): Array<{ name: string; node: TypeScript.Node }> {
  const required: Array<{ name: string; node: TypeScript.Node }> = [];
  const take = (node: TypeScript.VariableDeclaration | TypeScript.BindingElement): void => {
    if (ts.isIdentifier(node.name)) required.push({ name: node.name.text, node });
    else if (ts.isObjectBindingPattern(node.name)) node.name.elements.forEach(take);
  };
  const visit = (node: TypeScript.Node): void => {
    if (ts.isVariableDeclaration(node) && requiredPath(node) !== undefined) take(node);
    else ts.forEachChild(node, visit);
  };
  visit(source);
  const imported = source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) return [];
    const { name, namedBindings } = statement.importClause;
    const listed = !namedBindings ? [] : ts.isNamespaceImport(namedBindings) ? [namedBindings] : namedBindings.elements;
    return [
      ...(name ? [{ name: name.text, node: name as TypeScript.Node }] : []),
      ...listed.map((node) => ({ name: node.name.text, node: node as TypeScript.Node })),
    ];
  });
  return [...imported, ...required];
}

/** Source without the given nodes, and without lists and statements that have nothing left in them. */
function remove(source: TypeScript.SourceFile, doomed: Set<TypeScript.Node>, loads: ReadonlySet<string>): string {
  const spans: Span[] = [];
  const whole = new Set<TypeScript.Node>();
  const { text } = source;
  const isGone = (node: TypeScript.Node | undefined): boolean => node === undefined || doomed.has(node);

  const cutList = (elements: readonly TypeScript.Node[]): void => {
    for (const [index, element] of elements.entries()) {
      if (!doomed.has(element)) continue;
      const next = elements[index + 1];
      if (next) spans.push([element.getStart(source), startWithComments(text, next, source)]);
      else {
        const last = elements.filter((other) => !doomed.has(other)).at(-1);
        spans.push([last?.end ?? element.getStart(source), element.end]);
      }
    }
  };
  const visit = (node: TypeScript.Node): void => {
    if (doomed.has(node) && (ts.isStatement(node) || ts.isClassElement(node))) {
      whole.add(node);
      return;
    }
    ts.forEachChild(node, visit);
    if (ts.isImportDeclaration(node) && node.importClause) {
      const { name, namedBindings } = node.importClause;
      const elements = namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : undefined;
      const bindingsGone = elements ? elements.length > 0 && elements.every(isGone) : isGone(namedBindings);
      if (isGone(name) && bindingsGone) whole.add(node);
      else if (name && doomed.has(name)) spans.push([name.getStart(source), namedBindings!.getStart(source)]);
      else if (name && namedBindings && bindingsGone) spans.push([name.end, namedBindings.end]);
      if (elements && !bindingsGone) cutList(elements);
    } else if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      const { elements } = node.exportClause;
      if (elements.length > 0 && elements.every(isGone)) whole.add(node);
      else cutList(elements);
    } else if (ts.isObjectBindingPattern(node)) {
      if (node.elements.length > 0 && node.elements.every(isGone)) doomed.add(node.parent);
      else cutList(node.elements);
    } else if (ts.isObjectLiteralExpression(node)) {
      if (node.properties.length > 0 && node.properties.every(isGone))
        spans.push([node.getStart(source) + 1, node.end - 1]);
      else cutList(node.properties);
    } else if (ts.isArrayBindingPattern(node)) {
      if (node.elements.every((element) => ts.isOmittedExpression(element) || doomed.has(element)))
        doomed.add(node.parent);
      // Positions count: an emptied place stays.
      else
        for (const element of node.elements)
          if (doomed.has(element)) spans.push([element.getStart(source), element.end]);
    } else if (ts.isVariableStatement(node)) {
      const { declarations } = node.declarationList;
      if (declarations.every(isGone)) whole.add(node);
      else cutList(declarations);
    }
  };
  visit(source);
  for (const node of whole) {
    const left = ts.isSourceFile(node.parent) ? bareLoads(node as TypeScript.Statement, loads) : [];
    if (left.length > 0) spans.push([node.getStart(source), node.end, left.join('\n')]);
    else spans.push(lines(text, startWithComments(text, node, source), node.end));
  }
  return cut(text, spans);
}

/** Comments that must stay when what follows them goes: they are about the file, or declare types themselves. */
const STANDS_ALONE =
  /eslint-disable(?!-)|@ts-nocheck|@license|@preserve|^\/\*!|@file(?:overview)?\b|@vitest-environment|@jest-environment|@(?:typedef|callback|import)\b/;

/** Where a node starts, comments right above it included. */
function startWithComments(text: string, node: TypeScript.Node, source: TypeScript.SourceFile): number {
  let start = node.getStart(source);
  const comments = ts.getLeadingCommentRanges(text, node.pos) ?? [];
  for (const { pos, end } of comments.reverse()) {
    if (/\n\s*\n/.test(text.slice(end, start)) || STANDS_ALONE.test(text.slice(pos, end))) break;
    // A comment behind something else on its line is about that.
    if (/[^\s]/.test(text.slice(text.lastIndexOf('\n', pos - 1) + 1, pos))) break;
    start = pos;
  }
  return start;
}

/** Widens a span to whole lines when nothing else is on them, and to one of two blank lines around it. */
function lines(text: string, from: number, to: number): Span {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  const [trailing] = /^[ \t]*(?:\/\/[^\n]*)?(?:\r?\n|$)/.exec(text.slice(to)) ?? [];
  if (trailing === undefined || text.slice(lineStart, from).trim() !== '') return [from, to];
  const end = to + trailing.length;
  const opensBlock = /(?:^|\n[ \t]*|[{([][ \t]*)\r?\n$|^$/.test(text.slice(0, lineStart));
  const blank = opensBlock ? /^(?:[ \t]*\r?\n)+/.exec(text.slice(end)) : null;
  return [lineStart, end + (blank?.[0].length ?? 0)];
}

function cut(text: string, spans: Span[]): string {
  let result = '';
  let position = 0;
  for (const [from, to, instead] of [...spans].sort((left, right) => left[0] - right[0] || left[1] - right[1])) {
    if (from > position) result += text.slice(position, from);
    if (from >= position && instead !== undefined) result += instead;
    position = Math.max(position, to);
  }
  return `${(result + text.slice(position)).trimEnd()}\n`;
}
