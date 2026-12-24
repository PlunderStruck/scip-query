/** Takes declarations out of TypeScript and JavaScript source, along with the import and export names that go with them. */
import type TypeScript from 'typescript';
import type { SourceRange } from '../../queries/cleanup/unused.js';
import { loadTypeScript, ts } from '../../source/primitives/typescript.js';

interface SourceCuts {
  declarations: readonly SourceRange[];
  /** Zero-based places in import and export lists that name something removed. */
  names: ReadonlyArray<{ line: number; char: number }>;
  /** Module paths, as written, that lead to removed files. */
  modules: ReadonlySet<string>;
}

type Span = readonly [from: number, to: number];

/** The remaining source, or null when only an empty shell would be left. */
export function withoutCuts(file: string, text: string, cuts: SourceCuts): string | null {
  loadTypeScript();
  const source = parse(file, text);
  const doomed = new Set<TypeScript.Node>();
  for (const range of cuts.declarations) {
    const node = declarationAt(source, range);
    if (node) doomed.add(node);
  }
  for (const { line, char } of cuts.names) {
    const node = listedNameAt(source, positionOf(source, line, char));
    if (node) doomed.add(node);
  }
  for (const statement of source.statements) {
    const path = modulePath(statement);
    if (path !== undefined && cuts.modules.has(path)) doomed.add(statement);
  }
  if (doomed.size === 0) return text;

  const trimmed = remove(source, doomed);
  const rest = parse(file, trimmed);
  const before = usedNames(source);
  const after = usedNames(rest);
  const idle = importedNames(rest).filter(({ name }) => before.has(name) && !after.has(name));
  const result = idle.length === 0 ? trimmed : remove(rest, new Set(idle.map(({ node }) => node)));
  return parse(file, result).statements.every(isShell) ? null : result;
}

const parse = (file: string, text: string): TypeScript.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

/** Statements that do nothing on their own: `'use client'`, `export {}`. */
const isShell = (statement: TypeScript.Statement): boolean =>
  (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) ||
  (ts.isExportDeclaration(statement) &&
    !statement.moduleSpecifier &&
    statement.exportClause !== undefined &&
    ts.isNamedExports(statement.exportClause) &&
    statement.exportClause.elements.length === 0);

function positionOf(source: TypeScript.SourceFile, line: number, char: number): number {
  const lines = source.getLineStarts();
  return line < lines.length ? lines[line]! + char : source.end;
}

/** The outermost statement, member or list element that starts where the declaration does and ends with it. */
function declarationAt(source: TypeScript.SourceFile, range: SourceRange): TypeScript.Node | undefined {
  const start = positionOf(source, range.startLine, range.startChar);
  const end = positionOf(source, range.endLine, range.endChar);
  const search = (node: TypeScript.Node): TypeScript.Node | undefined => {
    if (node.pos > start || node.end < end) return undefined;
    if (isRemovable(node) && node.getStart(source) === start) return node;
    return ts.forEachChild(node, search);
  };
  return search(source);
}

const isRemovable = (node: TypeScript.Node): boolean =>
  ts.isStatement(node) || ts.isClassElement(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node);

/** The element of an import or export list at a position. */
function listedNameAt(source: TypeScript.SourceFile, position: number): TypeScript.Node | undefined {
  const search = (node: TypeScript.Node): TypeScript.Node | undefined => {
    if (position < node.pos || position >= node.end) return undefined;
    if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node) || ts.isNamespaceImport(node)) return node;
    if (ts.isImportClause(node) && node.name && position < node.name.end) return node.name;
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) return node;
    return ts.forEachChild(node, search);
  };
  return search(source);
}

function modulePath(statement: TypeScript.Statement): string | undefined {
  if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
    return statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : undefined;
  if (!ts.isImportEqualsDeclaration(statement) || !ts.isExternalModuleReference(statement.moduleReference))
    return undefined;
  const { expression } = statement.moduleReference;
  return ts.isStringLiteral(expression) ? expression.text : undefined;
}

/** Names the code uses outside its imports. */
function usedNames(source: TypeScript.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: TypeScript.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && !isMemberName(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function isMemberName(node: TypeScript.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (ts.isQualifiedName(parent)) return parent.right === node;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isJsxAttribute(parent)) &&
    parent.name === node
  );
}

function importedNames(source: TypeScript.SourceFile): Array<{ name: string; node: TypeScript.Node }> {
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) return [];
    const { name, namedBindings } = statement.importClause;
    const listed = !namedBindings ? [] : ts.isNamespaceImport(namedBindings) ? [namedBindings] : namedBindings.elements;
    return [
      ...(name ? [{ name: name.text, node: name as TypeScript.Node }] : []),
      ...listed.map((node) => ({ name: node.name.text, node: node as TypeScript.Node })),
    ];
  });
}

/** Source without the given nodes, and without lists and statements that have nothing left in them. */
function remove(source: TypeScript.SourceFile, doomed: Set<TypeScript.Node>): string {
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
      if (node.elements.every(isGone)) doomed.add(node.parent);
      else cutList(node.elements);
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
  for (const node of whole) spans.push(lines(text, startWithComments(text, node, source), node.end));
  return cut(text, spans);
}

/** Comments that must stay when what follows them goes. */
const ABOUT_THE_FILE =
  /eslint-disable(?!-)|@ts-nocheck|@license|@preserve|^\/\*!|@file(?:overview)?\b|@vitest-environment|@jest-environment/;

/** Where a node starts, comments right above it included. */
function startWithComments(text: string, node: TypeScript.Node, source: TypeScript.SourceFile): number {
  let start = node.getStart(source);
  const comments = ts.getLeadingCommentRanges(text, node.pos) ?? [];
  for (const { pos, end } of comments.reverse()) {
    if (/\n\s*\n/.test(text.slice(end, start)) || ABOUT_THE_FILE.test(text.slice(pos, end))) break;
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
  for (const [from, to] of [...spans].sort((left, right) => left[0] - right[0] || left[1] - right[1])) {
    if (from > position) result += text.slice(position, from);
    position = Math.max(position, to);
  }
  return `${(result + text.slice(position)).trimEnd()}\n`;
}
