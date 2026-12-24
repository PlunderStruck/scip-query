import ts from 'typescript';
import type { ScipDatabase } from '../../src/storage/db.js';
import { pathIn as pathInMemory } from './compiler.js';
import { enginePlaces, isOwnFile, placeOf } from './resolution.js';

/** A key where a value is made, with the places where the property it fills is declared. */
interface FilledKey {
  place: string;
  name: string;
  compiler: readonly string[];
  engine: readonly string[];
}

export interface KeyComparison {
  compared: number;
  missed: FilledKey[];
  /** The engine names a place that the compiler does not. */
  wrong: FilledKey[];
}

/** Compiler functions that its language service uses for the same question. */
interface Discriminating extends ts.TypeChecker {
  isTypeInvalidDueToUnionDiscriminant(type: ts.Type, literal: ts.Expression | ts.JsxAttributes): boolean;
  getContextualType(node: ts.Expression | ts.JsxAttributes, flags?: number): ts.Type | undefined;
  getPropertySymbolOfDestructuringAssignment(name: ts.Identifier): ts.Symbol | undefined;
}
/** Leaves out what type parameters would learn from the literal itself, as when a list of possible keys is made. */
const IGNORE_NODE_INFERENCES = 4;

/** Compares which declared property each key of an object literal and each attribute of JSX fills. */
export function compareKeys(
  db: ScipDatabase,
  program: ts.Program,
  pathIn: (file: ts.SourceFile) => string = pathInMemory,
  chosen: (path: string) => boolean = () => true,
): KeyComparison {
  const checker = program.getTypeChecker() as Discriminating;
  const files = program.getSourceFiles().filter((file) => isOwnFile(program, file));
  const own = new Set(files);
  const engine = enginePlaces(
    db,
    files.map((file) => pathIn(file)),
    ({ form }) => form === 'key',
  );
  const result: KeyComparison = { compared: 0, missed: [], wrong: [] };
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if ((!ts.isObjectLiteralExpression(node) && !ts.isJsxAttributes(node)) || isSpreadIntoList(node)) return;
    for (const member of node.properties) {
      const name = member.name && nameOf(member.name);
      if (!name) continue;
      const word = ts.isComputedPropertyName(member.name!) ? member.name.expression : member.name!;
      const place = placeOf(word, pathIn);
      const isTaken = isAssignedTo(node);
      if (isTaken && (!ts.isIdentifier(word) || isWithinDefault(node))) continue;
      const wanted = isTaken ? undefined : askedFor(checker, node);
      const taken = isTaken ? checker.getPropertySymbolOfDestructuringAssignment(word as ts.Identifier) : undefined;
      const filled = (wanted?.type ? filledProperties(checker, wanted.type, node, name) : taken ? [taken] : [])
        .flatMap(({ declarations = [] }) => declarations)
        .filter((declaration) => own.has(declaration.getSourceFile()) && (isTaken || isContract(declaration)));
      const compiler = [
        ...new Set(filled.map((declaration) => placeOf(ts.getNameOfDeclaration(declaration) ?? declaration, pathIn))),
      ];
      const found = engine(place);
      if (compiler.length > 0) result.compared += 1;
      else if (wanted?.isGuess || isDefault(node)) continue;
      const key: FilledKey = { place, name, compiler, engine: found.flat() };
      // Overloads share a name, and with it the properties of the options they take.
      if (found.some((places) => !places.some((one) => compiler.includes(one)))) result.wrong.push(key);
      else if (compiler.some((one) => !key.engine.includes(one))) result.missed.push(key);
    }
  };
  for (const file of files) {
    if (!chosen(pathIn(file))) continue;
    program.getSemanticDiagnostics(file);
    visit(file);
  }
  return result;
}

/** Whether a literal makes nothing but says where to put things, as in `({ name } = value)`. */
function isAssignedTo(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent))
    return parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  if (ts.isForOfStatement(parent)) return parent.initializer === node;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node && isAssignedTo(parent.parent);
  return ts.isArrayLiteralExpression(parent) && isAssignedTo(parent);
}

/**
 * Whether a pattern or one around it has a default, `{ a: { b } = other }`. The compiler looks for `b` in `other` alone
 * when it is asked about the name, though it knows better when it checks the types.
 */
function isWithinDefault(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) return isAssignedTo(parent);
  if (ts.isPropertyAssignment(parent)) return isWithinDefault(parent.parent);
  return ts.isArrayLiteralExpression(parent) && isWithinDefault(parent);
}

/**
 * Whether something is in the default of an assigned pattern, `({ a: { b } = … } = value)`. The compiler wants no more
 * of it there than the names of the pattern, though what it is put in place of has a type of its own.
 */
const isDefault = (node: ts.Node): boolean =>
  ts.findAncestor(node, (one) => {
    const { parent } = one as { parent?: ts.Node };
    return (
      parent !== undefined && ts.isBinaryExpression(parent) && parent.right === one && isWithinDefault(parent.left)
    );
  }) !== undefined;

function nameOf(name: ts.PropertyName | ts.JsxAttributeName): string | undefined {
  if (ts.isComputedPropertyName(name))
    return ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
  return ts.isJsxNamespacedName(name) ? undefined : name.text;
}

/** What the language service looks for when it is asked for the uses of a property. */
function filledProperties(
  checker: Discriminating,
  wanted: ts.Type,
  literal: ts.ObjectLiteralExpression | ts.JsxAttributes,
  name: string,
): ts.Symbol[] {
  const propertyOf = (type: ts.Type): ts.Symbol[] => {
    const found = checker.getPropertyOfType(type, name);
    return found ? [found] : [];
  };
  if (!wanted.isUnion()) return propertyOf(wanted);
  const left = wanted.types.filter((type) => !checker.isTypeInvalidDueToUnionDiscriminant(type, literal));
  // Of `{ text } | { image }` it would take both for `{ text: '' }`. The one that has every key is the one that is made.
  const names = literal.properties.flatMap((member) => (member.name && nameOf(member.name)) ?? []);
  const whole = left.filter((type) => names.every((each) => checker.getPropertyOfType(type, each)));
  return (whole.length > 0 ? whole : left.length > 0 ? left : wanted.types).flatMap(propertyOf);
}

/**
 * `send<T extends Event>(event: T)` asks for an `Event`: that `T` turns out to be the literal is no answer.
 * What the compiler would offer as keys there is one, but not in every such place.
 */
function askedFor(
  checker: Discriminating,
  literal: ts.ObjectLiteralExpression | ts.JsxAttributes,
): { type?: ts.Type; isGuess: boolean } | undefined {
  const wanted = checker.getContextualType(literal);
  if (!wanted || !isMadeBy(checker, wanted, literal))
    return wanted && { type: limitOf(checker, wanted), isGuess: false };
  const asked = checker.getContextualType(literal, IGNORE_NODE_INFERENCES);
  if (!asked || fallsBack(checker, literal)) return { isGuess: true };
  return { type: limitOf(checker, asked), isGuess: true };
}

const limitOf = (checker: ts.TypeChecker, type: ts.Type): ts.Type => checker.getBaseConstraintOfType(type) ?? type;

const partsOf = (type: ts.Type): ts.Type[] => (type.isUnionOrIntersection() ? type.types.flatMap(partsOf) : [type]);

/** Whether a type is that of an object literal in the same argument as this one, which it learned from there. */
const isMadeBy = (checker: ts.TypeChecker, type: ts.Type, literal: ts.Node): boolean => {
  const argument = ts.findAncestor(literal, isArgument);
  const isInArgument = (made: ts.Node): boolean =>
    ts.isObjectLiteralExpression(made) &&
    (made === literal || (argument !== undefined && ts.findAncestor(made, (node) => node === argument) !== undefined));
  // What a literal is together with what it spreads is written nowhere, but its keys are.
  return partsOf(type).some(
    (part) =>
      declarationsOf(part).some(isInArgument) ||
      checker
        .getPropertiesOfType(part)
        .some(({ declarations = [] }) => declarations.some((key) => isInArgument(key.parent))),
  );
};

const isArgument = (node: ts.Node): boolean =>
  !ts.isSourceFile(node) && ts.isCallOrNewExpression(node.parent) && node.parent.expression !== node;

/**
 * Whether a call has type parameters that stand for something when nothing is learned about them. `then<Result = T>` of
 * a promise does: the compiler then says that `load().then((found) => ({ … }))` makes another of what was loaded.
 */
function fallsBack(checker: ts.TypeChecker, literal: ts.Node): boolean {
  const call = ts.findAncestor(literal, isArgument)?.parent as ts.CallExpression | undefined;
  const declared = call && checker.getResolvedSignature(call)?.declaration;
  return declared?.typeParameters?.some((parameter) => (parameter as ts.TypeParameterDeclaration).default) ?? false;
}

/** Types written nowhere have no symbol, whatever the compiler's own types say. */
const declarationsOf = (type: ts.Type): readonly ts.Declaration[] =>
  (type.symbol as ts.Symbol | undefined)?.declarations ?? [];

/** For the elements of `[...(some ? [{ … }] : [])]` the compiler says that it expects nothing in particular. */
function isSpreadIntoList(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isSpreadElement(parent)) return ts.isArrayLiteralExpression(parent.parent);
  const passes = ts.isParenthesizedExpression(parent) || ts.isConditionalExpression(parent);
  return (passes || ts.isArrayLiteralExpression(parent)) && isSpreadIntoList(parent);
}

/** Whether a property is one that values have to follow, rather than the key of another value. */
const isContract = (declaration: ts.Declaration): boolean =>
  !ts.isObjectLiteralExpression(declaration.parent) && !ts.isJsxAttributes(declaration.parent);
