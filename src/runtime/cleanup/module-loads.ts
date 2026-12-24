/** What else is loaded when a file is, going by its source. */
import type TypeScript from 'typescript';
import { ts } from '../../source/typescript.js';
import { modulePath, parse } from './module-syntax.js';
import { namesUsedAsValues } from './used-names.js';

const TYPED = /\.[cm]?tsx?$/;

/** Paths of modules that load along with a file. An import only types use is gone once compiled. */
export function loadedPaths(file: string, text: string): Set<string> {
  const source = parse(file, text);
  const values = TYPED.test(file) ? namesUsedAsValues(source) : undefined;
  return new Set(
    source.statements.flatMap((statement) =>
      isErased(statement, values) ? [] : loadsIn(statement).map(({ path }) => path),
    ),
  );
}

/** What is left of a statement that goes when some modules have to load all the same: `import './x';`. */
export function bareLoads(statement: TypeScript.Statement, paths: ReadonlySet<string>): string[] {
  return loadsIn(statement).flatMap(({ path, text }) => (paths.has(path) ? [text] : []));
}

/** Paths that a file loads for nothing but what that does. */
export const pathsLoadedBare = (file: string, text: string): string[] =>
  parse(file, text).statements.flatMap((statement) =>
    loadsIn(statement).flatMap((load) =>
      load.text.replace(/;$/, '') === statement.getText().replace(/;$/, '') ? [load.path] : [],
    ),
  );

function loadsIn(statement: TypeScript.Statement): { path: string; text: string }[] {
  const path = modulePath(statement);
  if (path !== undefined) {
    if (ts.isImportEqualsDeclaration(statement)) return [{ path, text: `import '${path}';` }];
    const { moduleSpecifier } = statement as TypeScript.ImportDeclaration;
    return [{ path, text: `import ${moduleSpecifier.getText()};` }];
  }
  const found: { path: string; text: string }[] = [];
  const visit = (node: TypeScript.Node): void => {
    if (ts.isFunctionLike(node) || (ts.isPropertyDeclaration(node) && !isStatic(node))) return;
    const called = ts.isCallExpression(node) ? pathOfCall(node) : undefined;
    if (called !== undefined)
      found.push({ path: called, text: `${(ts.isAwaitExpression(node.parent) ? node.parent : node).getText()};` });
    ts.forEachChild(node, visit);
  };
  visit(statement);
  return found;
}

/** The path in `require('./x')` and `import('./x')`. */
function pathOfCall({ expression, arguments: [first] }: TypeScript.CallExpression): string | undefined {
  const isLoad =
    expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(expression) && expression.text === 'require');
  return isLoad && first && ts.isStringLiteralLike(first) ? first.text : undefined;
}

const isStatic = (node: TypeScript.Declaration): boolean =>
  (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static) !== 0;

/** Whether compiling leaves nothing of an import. `values` are the names the file uses at run time. */
function isErased(statement: TypeScript.Statement, values: ReadonlySet<string> | undefined): boolean {
  if (ts.isExportDeclaration(statement)) return statement.isTypeOnly;
  if (ts.isImportEqualsDeclaration(statement)) return values !== undefined && !values.has(statement.name.text);
  if (!ts.isImportDeclaration(statement) || !statement.importClause || !values) return false;
  const { isTypeOnly, name, namedBindings } = statement.importClause;
  if (isTypeOnly) return true;
  const listed = !namedBindings ? [] : ts.isNamespaceImport(namedBindings) ? [namedBindings] : namedBindings.elements;
  return ![name, ...listed.map((one) => one.name)].some((one) => one && values.has(one.text));
}
