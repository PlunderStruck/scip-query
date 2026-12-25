/** Which names a source file uses, declared by itself or not. */
import type TypeScript from 'typescript';
import { ts } from '../../source/typescript.js';
import { requiredPath } from './module-syntax.js';

/** Names the code uses outside its imports, in JavaScript also in the types that comments give. */
export const usedNames = (source: TypeScript.SourceFile): Set<string> => collectNames(source, () => false);

/** The same without those that only types use, which are gone once compiled. */
export const namesUsedAsValues = (source: TypeScript.SourceFile): Set<string> =>
  collectNames(
    source,
    (node) =>
      (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword),
  );

function collectNames(source: TypeScript.SourceFile, leavesOut: (node: TypeScript.Node) => boolean): Set<string> {
  const names = new Set<string>();
  const hasTypesInComments = /\.[cm]?jsx?$/.test(source.fileName);
  const visit = (node: TypeScript.Node): void => {
    if (isAboutAnotherFile(node) || leavesOut(node)) return;
    if (ts.isImportTypeNode(node)) return node.typeArguments?.forEach(visit);
    if (ts.isIdentifier(node) && !names.has(node.text) && isUse(node)) names.add(node.text);
    // The compiler hangs the comments in front of a node on it, but not among its children.
    if (hasTypesInComments) (node as { jsDoc?: TypeScript.JSDoc[] }).jsDoc?.forEach(visit);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** `import`, `require`, and `export { name } from './x'`, which are about names of the other file. */
const isAboutAnotherFile = (node: TypeScript.Node): boolean =>
  ts.isImportDeclaration(node) ||
  (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) ||
  (ts.isVariableDeclaration(node) && requiredPath(node) !== undefined);

const isUse = (node: TypeScript.Identifier): boolean => !isNameOfItsOwn(node) && !isOwn(node);

/** Whether a name is one that a function or block around it declares for itself. */
function isOwn(name: TypeScript.Identifier): boolean {
  for (let scope: TypeScript.Node = name.parent; !ts.isSourceFile(scope); scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((one) => declares(one, name.text))) return true;
    if (ts.isCatchClause(scope) && scope.variableDeclaration && declares(scope.variableDeclaration, name.text))
      return true;
    const statements = ts.isBlock(scope) ? scope.statements : [];
    const isHere = statements.some((one) =>
      ts.isVariableStatement(one)
        ? one.declarationList.declarations.some((declared) => declares(declared, name.text))
        : (ts.isFunctionDeclaration(one) || ts.isClassDeclaration(one)) && one.name?.text === name.text,
    );
    if (isHere) return true;
  }
  return false;
}

/** A parameter in `function(string): void`, as comments have it, has no name. */
function declares({ name }: { name?: TypeScript.BindingName }, text: string): boolean {
  if (!name) return false;
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some((element) => !ts.isOmittedExpression(element) && declares(element, text));
}

/** Whether an identifier says what something is called: a declaration, a member or a key. */
function isNameOfItsOwn(node: TypeScript.Identifier): boolean {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return false;
  if (ts.isQualifiedName(parent)) return parent.right === node;
  const { name, propertyName } = parent as { name?: TypeScript.Node; propertyName?: TypeScript.Node };
  return name === node || propertyName === node;
}
