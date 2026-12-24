/** The statements that load other modules, in TypeScript and JavaScript source. */
import type TypeScript from 'typescript';
import { loadTypeScript, ts } from '../../source/typescript.js';

export function parse(file: string, text: string): TypeScript.SourceFile {
  loadTypeScript();
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

/** The path of `const load = require('./load')`, `const { load } = require('./load')` and `require('./load')`. */
export function requiredPath(node: TypeScript.Node): string | undefined {
  let call: TypeScript.Expression | undefined;
  if (ts.isVariableDeclaration(node)) call = node.initializer;
  else if (ts.isExpressionStatement(node)) call = node.expression;
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return undefined;
  const [path] = call.arguments;
  return call.expression.text === 'require' && path && ts.isStringLiteralLike(path) ? path.text : undefined;
}

/** Statements and declarations at the top of a file that do nothing but load another one. */
export function loadingStatements(source: TypeScript.SourceFile): Array<{ path: string; node: TypeScript.Node }> {
  return source.statements.flatMap((statement) => {
    const nodes = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement];
    return nodes.flatMap((node: TypeScript.Statement | TypeScript.VariableDeclaration) => {
      const path = requiredPath(node) ?? (ts.isStatement(node) ? modulePath(node) : undefined);
      return path === undefined ? [] : [{ path, node }];
    });
  });
}

/** Whether a file still works once a module it loads and the statements that load it are both gone. */
export function canLose(file: string, text: string, modules: ReadonlySet<string>): boolean {
  const source = parse(file, text);
  const removable = loadingStatements(source).filter(({ path }) => modules.has(path)).length;
  let all = 0;
  const visit = (node: TypeScript.Node): void => {
    if (ts.isStringLiteralLike(node) && modules.has(node.text)) all += 1;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return all === removable;
}

export function modulePath(statement: TypeScript.Statement): string | undefined {
  if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
    return statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : undefined;
  if (!ts.isImportEqualsDeclaration(statement) || !ts.isExternalModuleReference(statement.moduleReference))
    return undefined;
  const { expression } = statement.moduleReference;
  return ts.isStringLiteral(expression) ? expression.text : undefined;
}
