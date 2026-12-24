import fc from 'fast-check';
import ts from 'typescript';
import type { Files } from './project.js';
import { KIT_PATH, typedPrograms } from './typed-program.js';

/**
 * The programs of `typedPrograms` as people write them in JavaScript: types stand in JSDoc comments, modules are ES or
 * CommonJS modules, and some classes are constructor functions with a prototype. Every name still means what it did.
 */
export const javascriptPrograms: fc.Arbitrary<{ files: Files }> = fc
  .tuple(typedPrograms, fc.array(fc.nat(9_999), { minLength: 20, maxLength: 200, size: 'max' }))
  .map(([{ files }, choices]) => ({ files: inJavaScript(files, choices) }))
  .map((program) => Object.assign(program, { [fc.toStringMethod]: () => shown(program.files) }));

const shown = (files: Files): string =>
  Object.entries(files)
    .filter(([path]) => !/\/(?:kit|slots)\./.test(path))
    .map(([path, text]) => `// ${path}\n${text}`)
    .join('\n');

/** What stands for TypeScript's own `x!`. */
const SURE = 'export declare function sure<T>(value: T): NonNullable<T>;\n';

/** The same kit in JavaScript. What only TypeScript can say comes from a file in TypeScript. */
const KIT_IN_JAVASCRIPT = `/** @import { Slots } from './slots' */
export { Slot, mark, slots } from './slots';
export * from './slots';

/**
 * @template T
 * @returns {T}
 */
export function given() {
  return /** @type {any} */ (null);
}
/** @type {<T>(value: T) => NonNullable<T>} */
export const sure = (value) => /** @type {any} */ (value);
/**
 * @template T
 * @param {T} value
 */
export const same = (value) => value;
/**
 * @template T
 * @param {readonly T[]} list
 * @returns {T | undefined}
 */
export function firstOf(list) {
  return list[0];
}
/** @template T @template {keyof T} K @param {T} from @param {K} key */
export function pick(from, key) {
  return from[key];
}
/**
 * @template A, B
 * @param {A} value
 * @param {(value: A) => B} change - what to do with it
 * @returns {B}
 */
export function apply(value, change) {
  return change(value);
}
/**
 * @template T
 * @template K
 * @param {readonly T[]} list
 * @param {(one: T) => K} keyOf
 */
export function groupBy(list, keyOf) {
  /** @type {Map<K, T[]>} */
  const groups = new Map();
  for (const one of list) groups.set(keyOf(one), [...(groups.get(keyOf(one)) ?? []), one]);
  return groups;
}
/**
 * @template T, U
 * @param {{ [key: string]: T }} from
 * @param {(value: T, key: string) => U} change
 * @returns {Record<string, U>}
 */
export function mapValues(from, change) {
  return Object.fromEntries(Object.entries(from).map(([key, value]) => [key, change(value, key)]));
}
/**
 * @template T
 * @param {function(): Promise<T>} run
 */
export async function retry(run) {
  return await run();
}
/** @template T */
export class Box {
  /** @param {T} held */
  constructor(held) {
    this.held = held;
  }
  /**
   * @template U
   * @param {U} value
   * @returns {Box<U>}
   */
  static of(value) {
    return new Box(value);
  }
  /**
   * @template U
   * @param {(value: T) => U} change
   */
  change(change) {
    return new Box(change(this.held));
  }
  get list() {
    return [this.held];
  }
}
/**
 * @template T
 * @param {T | null | undefined} value
 * @returns {value is T}
 */
export const isDefined = (value) => value != null;
/** @template T */
export class Base {
  /**
   * @param {object} options
   * @param {T} options.of
   * @param {(value: T) => unknown} options.check
   */
  constructor(options) {
    /** @readonly */
    this.of = options.of;
  }
}
/**
 * @template T, R
 * @typedef {object} Task
 * @property {T} input
 * @property {(input: T) => R} run
 * @property {(result: R) => unknown} [done]
 */
/**
 * @template T, R
 * @param {Task<T, R>} options
 * @returns {{ input: T, result: R }}
 */
export function task(options) {
  return { input: options.input, result: options.run(options.input) };
}
/**
 * @template T, K
 * @param {(one: T) => K} keyOf
 * @param {(a: K, b: K) => number} [keys]
 * @returns {(a: T, b: T) => number}
 */
export function compareBy(keyOf, keys) {
  return (a, b) => keys?.(keyOf(a), keyOf(b)) ?? 0;
}
/**
 * @template T
 * @overload
 * @param {T} value
 * @param {(value: T) => unknown} run
 * @returns {T}
 */
/**
 * @template T
 * @overload
 * @param {T} value
 * @param {ReadonlyArray<(value: T) => unknown>} runs
 * @returns {T[]}
 */
/** @param {any} value */
export function each(value) {
  return value;
}
/** @template T */
export class Chain {
  /** @param {T} held */
  constructor(held) {
    this.held = held;
  }
  /**
   * @template U
   * @overload
   * @this {Chain<U[]>}
   * @returns {U}
   */
  /**
   * @template U
   * @overload
   * @this {Chain<readonly U[]>}
   * @returns {U}
   */
  /**
   * @overload
   * @this {Chain<T>}
   * @returns {T}
   */
  /** @returns {unknown} */
  first() {
    return this.held;
  }
}
`;

function inJavaScript(files: Files, choices: readonly number[]): Files {
  let at = 0;
  const choose = (options: number): number => (choices[at++ % choices.length] ?? 0) % options;
  const kit = files[KIT_PATH]!;
  const result: Record<string, string> =
    choose(2) === 0
      ? { [KIT_PATH]: kit + SURE }
      : {
          'src/kit.js': KIT_IN_JAVASCRIPT,
          'src/slots.ts': kit.slice(kit.indexOf('export enum Slot'), kit.indexOf('export class Base')),
        };
  for (const [path, text] of Object.entries(files)) {
    if (path === KIT_PATH) continue;
    const { code, globals } = new Translation(ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true), choose);
    result[path.replace(/ts$/, 'js')] = code;
    if (globals) result[path.replace(/\.ts$/, '-globals.d.ts')] = globals;
  }
  return result;
}

/** Who a name of another file is needed by. */
interface Import {
  from: string;
  asType: boolean;
  asValue: boolean;
}

class Translation {
  readonly code: string;
  /** `declare global`, which has no way to be said in JavaScript. */
  globals = '';
  readonly #source: ts.SourceFile;
  readonly #choose: (options: number) => number;
  readonly #common: boolean;
  readonly #imports = new Map<string, Import>();
  /** Names that are asked for as `kit.name`. */
  readonly #spaced = new Set<string>();
  /** Names whose module is written out wherever a type needs them. */
  readonly #inline = new Set<string>();
  readonly #given: string[] = [];

  constructor(source: ts.SourceFile, choose: (options: number) => number) {
    this.#source = source;
    this.#choose = choose;
    this.#common = choose(3) === 2;
    const body: string[] = [];
    this.#imports.set('sure', { from: './kit', asType: false, asValue: false });
    for (const statement of source.statements)
      if (ts.isImportDeclaration(statement)) {
        const from = (statement.moduleSpecifier as ts.StringLiteral).text;
        for (const { name } of (statement.importClause!.namedBindings as ts.NamedImports).elements) {
          // In a comment the name of a value may stand for its type.
          if (name.text === 'Iterable') continue;
          this.#imports.set(name.text, { from, asType: false, asValue: false });
          const how = choose(8);
          if (how > 5) this.#inline.add(name.text);
          if (how === 5) this.#spaced.add(name.text);
        }
      }
    for (const statement of source.statements) if (!ts.isImportDeclaration(statement)) body.push(this.#js(statement));
    if (this.#common && this.#given.length > 0) body.push(this.#handedOut());
    this.code = [...this.#importing(), ...body, ''].join('\n');
  }

  // Modules

  #path(from: string): string {
    return this.#choose(2) === 0 ? `${from}.js` : from;
  }

  #importing(): string[] {
    const lines: string[] = [];
    const values = new Map<string, string[]>();
    const types = new Map<string, string[]>();
    const spaces = new Set<string>();
    for (const [name, { from, asType, asValue }] of this.#imports) {
      if (this.#spaced.has(name) ? asValue || asType : false) spaces.add(from);
      else if (asValue) values.set(from, [...(values.get(from) ?? []), name]);
      else if (asType && !this.#inline.has(name)) types.set(from, [...(types.get(from) ?? []), name]);
    }
    for (const from of spaces) {
      const [name, path] = [spaceOf(from), this.#path(from)];
      lines.push(this.#common ? `const ${name} = require('${path}');` : `import * as ${name} from '${path}';`);
    }
    for (const [from, names] of values) {
      const [list, path] = [names.join(', '), this.#path(from)];
      lines.push(this.#common ? `const { ${list} } = require('${path}');` : `import { ${list} } from '${path}';`);
    }
    for (const [from, names] of types)
      if (from !== './kit' && this.#choose(2) === 0)
        for (const name of names) lines.push(`/** @typedef {import('${this.#path(from)}').${name}} ${name} */`);
      else lines.push(`/** @import { ${names.join(', ')} } from '${this.#path(from)}' */`);
    if (!this.#common && this.#given.length === 0) lines.push('export {};');
    return lines;
  }

  /** `module.exports = { … }`, or one line for each name. */
  #handedOut(): string {
    if (this.#choose(2) === 0) return `module.exports = { ${this.#given.join(', ')} };`;
    return this.#given
      .map((name) => `${this.#choose(2) === 0 ? 'exports' : 'module.exports'}.${name} = ${name};`)
      .join('\n');
  }

  // Code

  #js(node: ts.Node): string {
    if (ts.isIdentifier(node)) return this.#value(node);
    if (ts.isPropertyAccessExpression(node))
      return `${this.#js(node.expression)}${this.#between(node.expression, node)}`;
    if (ts.isNonNullExpression(node)) return `${this.#needs('sure')}(${this.#js(node.expression)})`;
    if (ts.isAsExpression(node)) return this.#cast(node.type, this.#js(node.expression));
    if (ts.isSatisfiesExpression(node))
      return `/** @satisfies {${this.#type(node.type)}} */ (${this.#js(node.expression)})`;
    if (ts.isCallExpression(node) && node.typeArguments?.[0])
      return this.#cast(
        node.typeArguments[0],
        `${this.#js(node.expression)}(${node.arguments.map((one) => this.#js(one)).join(', ')})`,
      );
    if (ts.isInterfaceDeclaration(node)) return this.#record(node.name.text, node.members, parentOf(node));
    if (ts.isTypeAliasDeclaration(node))
      return ts.isTypeLiteralNode(node.type)
        ? this.#record(node.name.text, node.type.members, undefined)
        : this.#comment([`@typedef {${this.#type(node.type)}} ${node.name.text}`]);
    if (ts.isClassDeclaration(node)) return this.#class(node);
    if (ts.isFunctionDeclaration(node)) return this.#function(node);
    if (ts.isModuleDeclaration(node)) return this.#global(node);
    if (ts.isPropertyAssignment(node)) return `${node.name.getText()}: ${this.#js(node.initializer)}`;
    if (ts.isBindingElement(node)) return node.getText();
    return this.#copy(node);
  }

  #copy(node: ts.Node): string {
    const { text } = this.#source;
    let [result, at] = ['', node.getStart()];
    ts.forEachChild(node, (child) => {
      result += text.slice(at, child.getStart()) + this.#js(child);
      at = child.end;
    });
    return result + text.slice(at, node.end);
  }

  #between(from: ts.Node, node: ts.Node): string {
    return this.#source.text.slice(from.end, node.end);
  }

  #value(node: ts.Identifier): string {
    return this.#needs(node.text);
  }

  #needs(name: string): string {
    const known = this.#imports.get(name);
    if (known) known.asValue = true;
    return known && this.#spaced.has(name) ? `${spaceOf(known.from)}.${name}` : name;
  }

  #cast(type: ts.TypeNode, value: string): string {
    return `/** @type {${this.#type(type)}} */ (${value})`;
  }

  #comment(lines: readonly string[]): string {
    if (lines.length === 1 && this.#choose(2) === 0) return `/** ${lines[0]} */`;
    return `/**\n${lines.map((line) => ` * ${line}\n`).join('')} */`;
  }

  /** The keyword that hands a declaration out, or a note to do it at the end. */
  #out(node: ts.Node, name: string): string {
    if (!ts.canHaveModifiers(node) || !ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword))
      return '';
    this.#given.push(name);
    return this.#common ? '' : 'export ';
  }

  #function(node: ts.FunctionDeclaration): string {
    const name = node.name!.text;
    const names = node.parameters.map((one) => one.name.getText());
    const types = (): string[] => node.parameters.map((one) => this.#type(one.type!));
    const signature = (): string =>
      `(${types()
        .map((type, at) => `${names[at]}: ${type}`)
        .join(', ')}) => Promise<void>`;
    const body = this.#js(node.body!);
    const list = names.join(', ');
    switch (this.#choose(8)) {
      case 1: {
        const inline = types().map((type, at) => `/** @type {${type}} */ ${names[at]}`);
        return `${this.#out(node, name)}async function ${name}(${inline.join(', ')}) ${body}\n`;
      }
      case 2:
        return `${this.#comment([`@type {${signature()}}`])}\n${this.#out(node, name)}const ${name} = async (${list}) => ${body};\n`;
      case 3: {
        const params = types().map((type, at) => `@param {${type}} ${names[at]}`);
        const callback = this.#comment([`@callback Run${name}`, ...params, '@returns {Promise<void>}']);
        return `${callback}\n\n/** @type {Run${name}} */\n${this.#out(node, name)}const ${name} = async function (${list}) ${body};\n`;
      }
      case 4: {
        const fields = types().map((type, at) => `@param {${type}} options.${names[at]}`);
        const comment = this.#comment([`@param {${this.#choose(2) === 0 ? 'Object' : 'object'}} options`, ...fields]);
        return `${comment}\n${this.#out(node, name)}async function ${name}({ ${list} }) ${body}\n`;
      }
      case 5: {
        const fields = types().map((type, at) => `${names[at]}: ${type}`);
        const comment = this.#comment([`@param {{ ${fields.join(', ')} }} options`]);
        return `${comment}\n${this.#out(node, name)}async function ${name}({ ${list} }) ${body}\n`;
      }
      case 6: {
        const params = types().map((type, at) => `@param {${type}} [${names[at]}]`);
        const filled = names.map((one) => `${one} = ${this.#filler()}()`);
        return `${this.#comment(params)}\n${this.#out(node, name)}async function ${name}(${filled.join(', ')}) ${body}\n`;
      }
      default: {
        const comment = this.#comment(
          types().map((type, at) => `@param {${type}} ${names[at]}${this.#choose(3) === 2 ? ' - what it needs' : ''}`),
        );
        if (!this.#common || this.#choose(2) === 0)
          return `${comment}\n${this.#out(node, name)}async function ${name}(${list}) ${body}\n`;
        const holder = this.#choose(2) === 0 ? 'exports' : 'module.exports';
        return `${comment}\n${holder}.${name} = async function ${this.#choose(2) === 0 ? name : ''}(${list}) ${body};\n`;
      }
    }
  }

  #class(node: ts.ClassDeclaration): string {
    const name = node.name!.text;
    const parent = parentOf(node);
    const outward = ts.isSourceFile(node.parent);
    if (outward && !parent && this.#choose(3) === 2) return this.#constructorFunction(node, name);
    // Here the name has to be the one that the clause has.
    const written = parent?.typeArguments?.map((one) => this.#type(one)).join(', ');
    const extending = written ? `${this.#comment([`@extends {${this.#js(parent!.expression)}<${written}>}`])}\n` : '';
    const fields = node.members.filter(ts.isPropertyDeclaration);
    const filled = fields.length > 0 && this.#choose(3) === 2;
    const members = node.members
      .filter((member) => !(filled && ts.isPropertyDeclaration(member)))
      .map((member) => `  ${this.#member(member)}`);
    if (filled) members.unshift(`  constructor() {\n${parent ? '    super();\n' : ''}${this.#filled(fields)}  }`);
    const base = parent ? ` extends ${this.#js(parent.expression)}` : '';
    const body = `${base} {\n${members.join('\n')}\n}`;
    if (outward && this.#common && this.#choose(4) === 3) {
      // Known to the rest of the file as well.
      this.#given.push(name);
      return `${extending}const ${name} = class${body};\n`;
    }
    return `${extending}${this.#out(node, name)}class ${name}${body}\n`;
  }

  /** Fields that the constructor fills. */
  #filled(fields: readonly ts.PropertyDeclaration[]): string {
    return fields
      .map(
        ({ name, type }) =>
          `    /** @type {${this.#type(type!)}} */\n    this.${name.getText()} = ${this.#filler()}();\n`,
      )
      .join('');
  }

  /** `given`, which the file may not have asked for yet. */
  #filler(): string {
    if (!this.#imports.has('given')) this.#imports.set('given', { from: './kit', asType: false, asValue: true });
    return this.#needs('given');
  }

  #member(member: ts.ClassElement): string {
    if (ts.isPropertyDeclaration(member))
      return `${this.#comment([`@type {${this.#type(member.type!)}}`])}\n  ${member.name.getText()};`;
    if (ts.isMethodDeclaration(member)) {
      const how = this.#choose(3) === 2 ? '@type {() => ' : '@returns {';
      const comment = member.type ? `${this.#comment([`${how}${this.#type(member.type)}}`])}\n  ` : '';
      return `${comment}${member.name.getText()}() ${this.#js(member.body!)}`;
    }
    if (!ts.isConstructorDeclaration(member)) throw new Error(`No JavaScript for ${member.getText()}`);
    const [held] = member.parameters;
    if (!held) return `constructor() ${this.#js(member.body!)}`;
    const [name, type] = [held.name.getText(), this.#type(held.type!)];
    const set = `this.${name} = ${name};`;
    if (this.#choose(2) === 0)
      return `${this.#comment([`@param {${type}} ${name}`])}\n  constructor(${name}) {\n    ${set}\n  }`;
    return `constructor(${name}) {\n    /** @type {${type}} */\n    ${set}\n  }`;
  }

  /** `function Shape() { … }` and what its prototype gets. */
  #constructorFunction(node: ts.ClassDeclaration, name: string): string {
    const [fields, methods] = [
      node.members.filter(ts.isPropertyDeclaration),
      node.members.filter(ts.isMethodDeclaration),
    ];
    const start = `/** @constructor */\n${this.#out(node, name)}function ${name}() {\n${this.#filled(fields)}}\n`;
    const parts = methods.map(({ name: method, type, body }) => {
      const comment = this.#comment([`@returns {${this.#type(type!)}}`]);
      return { comment, method: method.getText(), code: this.#js(body!) };
    });
    if (parts.length > 0 && this.#choose(3) === 2) {
      const inside = parts.map(({ comment, method, code }) =>
        this.#choose(2) === 0
          ? `  ${comment}\n  ${method}() ${code},\n`
          : `  ${comment}\n  ${method}: function () ${code},\n`,
      );
      return `${start}${name}.prototype = {\n${inside.join('')}};\n`;
    }
    const given = parts.map(({ comment, method, code }) => {
      const own = this.#choose(2) === 0 ? '' : ` ${method}`;
      return `${comment}\n${name}.prototype.${method} = function${own}() ${code};\n`;
    });
    return `${start}${given.join('')}`;
  }

  /** `@typedef` with a line for each member, or with a type in braces. */
  #record(
    name: string,
    members: ts.NodeArray<ts.TypeElement>,
    parent: ts.ExpressionWithTypeArguments | undefined,
  ): string {
    const parts = members.map((member) => {
      const of = this.#type((member as ts.PropertySignature | ts.MethodSignature).type!);
      return { name: member.name!.getText(), type: ts.isMethodSignature(member) ? `() => ${of}` : of };
    });
    if (!parent && parts.length > 0 && this.#choose(2) === 0) {
      const lines = parts.map((one) => `@property {${one.type}} ${one.name}`);
      return this.#comment([`@typedef {${this.#choose(2) === 0 ? 'Object' : 'object'}} ${name}`, ...lines]);
    }
    const literal = `{ ${parts.map((one) => `${one.name}: ${one.type}`).join(this.#choose(2) === 0 ? ', ' : '; ')} }`;
    return this.#comment([`@typedef {${parent ? `${this.#type(parent)} & ` : ''}${literal}} ${name}`]);
  }

  #global(node: ts.ModuleDeclaration): string {
    const text = node.getText();
    const imports = [...this.#imports]
      .filter(([name]) => new RegExp(`\\b${name}\\b`).test(text))
      .map(([name, { from }]) => `import { ${name} } from '${from}';\n`);
    this.globals += `${imports.join('')}${text}\nexport {};\n`;
    return '';
  }

  // Types

  #type(node: ts.TypeNode): string {
    if (ts.isTypeReferenceNode(node)) return this.#reference(node.typeName.getText(), node.typeArguments ?? []);
    if (ts.isExpressionWithTypeArguments(node))
      return this.#reference(node.expression.getText(), node.typeArguments ?? []);
    if (ts.isFunctionTypeNode(node))
      return this.#choose(3) === 2 ? `function(): ${this.#type(node.type)}` : `() => ${this.#type(node.type)}`;
    if (ts.isUnionTypeNode(node)) return node.types.map((one) => this.#type(one)).join(' | ');
    if (ts.isParenthesizedTypeNode(node)) return `(${this.#type(node.type)})`;
    if (ts.isTupleTypeNode(node)) return `[${node.elements.map((one) => this.#type(one)).join(', ')}]`;
    if (ts.isTypeOperatorNode(node)) return `readonly ${this.#type(node.type)}`;
    if (ts.isArrayTypeNode(node)) return `${this.#type(node.elementType)}[]`;
    if (ts.isTypeLiteralNode(node)) {
      const parts = node.members.map(
        (one) => `${one.name!.getText()}: ${this.#type((one as ts.PropertySignature).type!)}`,
      );
      return `{ ${parts.join(', ')} }`;
    }
    return node.getText();
  }

  #reference(name: string, given: readonly ts.TypeNode[]): string {
    const dot = this.#choose(4) === 3 ? '.' : '';
    if (name === 'Record' && this.#choose(2) === 1) name = 'Object';
    const known = this.#imports.get(name);
    if (known) {
      known.asType = true;
      if (this.#spaced.has(name)) name = `${spaceOf(known.from)}.${name}`;
      if (this.#inline.has(name)) name = `import('${this.#path(known.from)}').${name}`;
    }
    return given.length === 0 ? name : `${name}${dot}<${given.map((one) => this.#type(one)).join(', ')}>`;
  }
}

/** `./kit` as `theKit` */
const spaceOf = (from: string): string => `the${from[2]!.toUpperCase()}${from.slice(3)}`;

const parentOf = (node: ts.ClassDeclaration | ts.InterfaceDeclaration): ts.ExpressionWithTypeArguments | undefined =>
  node.heritageClauses?.[0]?.types[0];
