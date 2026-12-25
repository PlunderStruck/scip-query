import fc from 'fast-check';
import type { Files } from './project.js';

/**
 * Random programs in which every expression has a type that is known while it is
 * written, so that a chain like `(await orders.get(id)!).items.map((item) => item.owner)`
 * always means something. The same few names are used for the fields of every
 * type: whoever gets a type wrong ends up at the wrong declaration.
 */
export const typedPrograms: fc.Arbitrary<{ files: Files }> = fc
  .array(fc.nat(9_999), { minLength: 40, maxLength: 400, size: 'max' })
  .map((choices) => ({ files: new Writer(choices).project() }))
  .map((program) => Object.assign(program, { [fc.toStringMethod]: () => shown(program.files) }));

const shown = (files: Files): string =>
  Object.entries(files)
    .filter(([path]) => path !== KIT_PATH)
    .map(([path, text]) => `// ${path}\n${text}`)
    .join('\n');

type Type =
  | { is: 'string' | 'number' | 'boolean' }
  | { is: 'object'; shape: Shape }
  | { is: 'choice'; choice: Choice }
  | { is: 'array' | 'promise' | 'map' | 'set' | 'maybe' | 'maker' | 'record' | 'box' | 'partial'; of: Type }
  | { is: 'pair'; first: Type; second: Type }
  /** An object literal nobody gave a type. */
  | { is: 'literal'; fields: Map<string, Type> };

interface Shape {
  name: string;
  file: string;
  kind: 'interface' | 'class' | 'alias';
  parent: Shape | null;
  fields: Map<string, Type>;
  methods: Map<string, Type>;
}

/** `{ kind: 'a'; … } | { kind: 'b'; … }` */
interface Choice {
  name: string;
  file: string;
  cases: Array<{ kind: string; fields: Map<string, Type> }>;
}

interface Value {
  text: string;
  type: Type;
}

const FIELDS = ['id', 'name', 'value', 'items', 'next', 'owner'] as const;
const METHODS = ['load', 'copy', 'find', 'open'] as const;
export const KIT_PATH = 'src/kit.ts';
const KIT = `export declare function given<T>(): T;
export const same = <T>(value: T): T => value;
export function firstOf<T>(list: readonly T[]): T | undefined {
  return list[0];
}
export function pick<T, K extends keyof T>(from: T, key: K): T[K] {
  return from[key];
}
export function apply<A, B>(value: A, change: (value: A) => B): B {
  return change(value);
}
export function groupBy<T, K>(list: readonly T[], keyOf: (one: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const one of list) groups.set(keyOf(one), [...(groups.get(keyOf(one)) ?? []), one]);
  return groups;
}
export function mapValues<T, U>(from: Record<string, T>, change: (value: T, key: string) => U): Record<string, U> {
  return Object.fromEntries(Object.entries(from).map(([key, value]) => [key, change(value, key)]));
}
export async function retry<T>(run: () => Promise<T>): Promise<T> {
  return await run();
}
export class Box<T> {
  constructor(readonly held: T) {}
  static of<U>(value: U): Box<U> {
    return new Box(value);
  }
  change<U>(change: (value: T) => U): Box<U> {
    return new Box(change(this.held));
  }
  get list(): T[] {
    return [this.held];
  }
}
export const isDefined = <T>(value: T | null | undefined): value is T => value != null;
export enum Slot {
  Left = 'left',
  Third = 3,
  Fourth,
}
export const mark = Symbol('mark');
export const word = 'word';
export interface Slots<T> {
  [Slot.Left]: T;
  [Slot.Third]: T[];
  [Slot.Fourth]: () => T;
  [mark]: T;
  [word]: T;
}
export function slots<T>(value: T): Slots<T> {
  return { [Slot.Left]: value, [Slot.Third]: [value], [Slot.Fourth]: () => value, [mark]: value, [word]: value };
}
export class Base<T> {
  readonly of: T;
  constructor(options: { of: T; check: (value: T) => unknown }) {
    this.of = options.of;
  }
}
export function task<T, R>(options: {
  input: T;
  run: (input: T) => R;
  done?: (result: R) => unknown;
}): { input: T; result: R } {
  return { input: options.input, result: options.run(options.input) };
}
export declare function compareBy<T, K>(keyOf: (one: T) => K, keys?: (a: K, b: K) => number): (a: T, b: T) => number;
export function each<T>(value: T, run: (value: T) => unknown): T;
export function each<T>(value: T, runs: ReadonlyArray<(value: T) => unknown>): T[];
export function each<T>(value: T): T | T[] {
  return value;
}
export class Chain<T> {
  constructor(readonly held: T) {}
  first<U>(this: Chain<readonly U[]>): U;
  first(this: Chain<T>): T;
  first(): unknown {
    return this.held;
  }
}
/** A value with the name of a type that everyone has. */
export const Iterable = 'not a type';
`;
const KIT_NAMES = [
  ...KIT.matchAll(/^export (?:declare )?(?:async )?(?:const|function|enum|interface|class) (\w+)/gm),
].map(([, name]) => name!);

/** Turns a list of numbers into a program. When the list runs out everything is the first option, which is the simplest. */
class Writer {
  readonly #choices: readonly number[];
  #at = 0;
  #names = 0;
  /** Open functions that are not `async`. */
  #plain = 0;
  readonly #shapes: Shape[] = [];
  readonly #variants: Choice[] = [];

  constructor(choices: readonly number[]) {
    this.#choices = choices;
  }

  #choose(options: number): number {
    return (this.#choices[this.#at++] ?? 0) % options;
  }

  #one<T>(options: readonly T[]): T {
    return options[this.#choose(options.length)]!;
  }

  #name(start: string): string {
    return `${start}${this.#names++}`;
  }

  project(): Files {
    const files = ['src/types0.ts', 'src/types1.ts'];
    for (let left = 2 + this.#choose(4); left > 0; left--) {
      const name = this.#name('Shape');
      const kind = this.#one(['interface', 'class', 'alias'] as const);
      const earlier = this.#shapes.filter((one) => one.kind === kind && kind !== 'alias');
      const parent = earlier.length > 0 && this.#choose(3) === 1 ? this.#one(earlier) : null;
      this.#shapes.push({ name, file: this.#one(files), kind, parent, fields: new Map(), methods: new Map() });
    }
    for (let left = this.#choose(3); left > 0; left--)
      this.#variants.push({ name: this.#name('Choice'), file: this.#one(files), cases: [] });
    for (const shape of this.#shapes) {
      const taken = this.#members(shape.parent);
      for (const field of FIELDS)
        if (!taken.has(field) && this.#choose(3) !== 2) shape.fields.set(field, this.#type(2, shape));
      if (shape.kind !== 'alias')
        for (const method of METHODS)
          if (!taken.has(method) && this.#choose(4) === 3) shape.methods.set(method, this.#type(2, shape));
    }
    for (const variant of this.#variants)
      for (const kind of ['a', 'b', 'c'].slice(0, 2 + this.#choose(2)))
        variant.cases.push({
          kind,
          fields: new Map(FIELDS.filter(() => this.#choose(2) === 0).map((field) => [field, this.#type(1, null)])),
        });

    const result: Record<string, string> = { [KIT_PATH]: KIT };
    for (const file of files) result[file] = this.#typesIn(file);
    const everywhere: Value[] = [];
    for (let at = 0; at < 2; at++) {
      const functions: string[] = [];
      if (this.#choose(3) === 2) functions.push(this.#globals(everywhere));
      const inReach = [...everywhere];
      if (this.#choose(3) === 2) functions.push(this.#companion(inReach));
      for (let left = 1 + this.#choose(3); left > 0; left--) functions.push(this.#function(inReach));
      const body = functions.join('\n');
      result[`src/use${at}.ts`] = this.#importing(body, `src/use${at}.ts`);
    }
    return result;
  }

  #members(shape: Shape | null): Map<string, Type> {
    if (!shape) return new Map();
    return new Map([...this.#members(shape.parent), ...shape.fields, ...shape.methods]);
  }

  #fields(shape: Shape | null): Map<string, Type> {
    return shape ? new Map([...this.#fields(shape.parent), ...shape.fields]) : new Map();
  }

  #type(depth: number, around: Shape | null): Type {
    const objects = this.#shapes.length;
    const pick = this.#choose(depth > 0 ? 16 : 6);
    if (pick < 4) return { is: 'object', shape: this.#shapes[(pick + this.#choose(objects)) % objects]! };
    if (pick === 4) return { is: this.#one(['string', 'number', 'boolean'] as const) };
    if (pick === 5)
      return this.#variants.length > 0 && around === null
        ? { is: 'choice', choice: this.#one(this.#variants) }
        : { is: 'object', shape: this.#one(this.#shapes) };
    if (pick === 6) return { is: 'pair', first: this.#type(depth - 1, around), second: this.#type(depth - 1, around) };
    if (pick === 7) return { is: 'partial', of: { is: 'object', shape: this.#one(this.#shapes) } };
    const kinds = ['array', 'array', 'promise', 'map', 'set', 'maybe', 'maker', 'record', 'box'] as const;
    const is = kinds[pick - 8] ?? 'array';
    const of = this.#type(depth - 1, around);
    // `T | undefined | undefined` and promises of promises are not types of their own.
    if (is === 'maybe' && (of.is === 'maybe' || of.is === 'partial')) return of;
    if (is === 'promise' && of.is === 'promise') return of;
    return { is, of };
  }

  // Types as text

  #written(type: Type): string {
    switch (type.is) {
      case 'object':
        return type.shape.name;
      case 'choice':
        return type.choice.name;
      case 'array':
        return this.#choose(2) === 0 ? `Array<${this.#written(type.of)}>` : `readonly (${this.#written(type.of)})[]`;
      case 'promise':
        return `Promise<${this.#written(type.of)}>`;
      case 'map':
        return `Map<string, ${this.#written(type.of)}>`;
      case 'set':
        return `Set<${this.#written(type.of)}>`;
      case 'maybe':
        return `${this.#grouped(type.of)} | undefined`;
      case 'maker':
        return `() => ${this.#written(type.of)}`;
      case 'record':
        return `Record<string, ${this.#written(type.of)}>`;
      case 'box':
        return `Box<${this.#written(type.of)}>`;
      case 'partial':
        return `Partial<${this.#written(type.of)}>`;
      case 'pair':
        return `[${this.#grouped(type.first)}, ${this.#grouped(type.second)}]`;
      case 'literal':
        return `{ ${[...type.fields].map(([name, field]) => `${name}: ${this.#written(field)}`).join('; ')} }`;
      default:
        return type.is;
    }
  }

  #grouped(type: Type): string {
    const text = this.#written(type);
    return type.is === 'maker' ? `(${text})` : text;
  }

  #typesIn(file: string): string {
    const parts = this.#shapes.filter((shape) => shape.file === file).map((shape) => this.#shapeText(shape));
    for (const { name, cases } of this.#variants.filter((variant) => variant.file === file)) {
      const texts = cases.map(({ kind, fields }) => {
        const inside = [...fields].map(([field, type]) => ` ${field}: ${this.#written(type)};`).join('');
        return `  | { kind: '${kind}';${inside} }`;
      });
      parts.push(`export type ${name} =\n${texts.join('\n')};\n`);
    }
    return this.#importing(parts.join('\n'), file);
  }

  #shapeText({ name, kind, parent, fields, methods }: Shape): string {
    const start = kind === 'class' ? '!' : '';
    const lines = [...fields].map(([field, type]) => `  ${field}${start}: ${this.#written(type)};`);
    for (const [method, type] of methods)
      lines.push(
        kind === 'class'
          ? `  ${method}(): ${this.#written(type)} {\n    return given();\n  }`
          : `  ${method}(): ${this.#written(type)};`,
      );
    if (kind === 'alias') return `export type ${name} = {\n${lines.join('\n')}\n};\n`;
    return `export ${kind} ${name}${parent ? ` extends ${parent.name}` : ''} {\n${lines.join('\n')}\n}\n`;
  }

  /** Text with imports for everything it names that is declared elsewhere. */
  #importing(text: string, path: string): string {
    const words = new Set(text.match(/\w+/g));
    const from = new Map<string, string[]>();
    const kit = [...new Set(KIT_NAMES)].map((name) => ({ name, file: KIT_PATH }));
    const known = [...this.#shapes, ...this.#variants, ...kit];
    for (const { name, file } of known)
      if (file !== path && words.has(name)) from.set(file, [...(from.get(file) ?? []), name]);
    const imports = [...from].map(([file, names]) => `import { ${names.join(', ')} } from './${file.slice(4, -3)}';`);
    return imports.length > 0 ? `${imports.join('\n')}\n\n${text}` : text || 'export {};\n';
  }

  // Code

  /** Something that every file has without an import. */
  #globals(everywhere: Value[]): string {
    const [variable, member] = [this.#name('global'), this.#name('member')];
    const [first, second] = [this.#type(1, null), this.#type(1, null)];
    everywhere.push(
      { text: variable, type: first },
      { text: `globalThis.${variable}`, type: first },
      { text: `window.${member}`, type: second },
    );
    return [
      'declare global {',
      `  var ${variable}: ${this.#written(first)};`,
      `  interface Window {\n    ${member}: ${this.#written(second)};\n  }`,
      '}\n',
    ].join('\n');
  }

  /** A value with the name of a type that the file imports. */
  #companion(inReach: Value[]): string {
    const named = [...this.#shapes.filter(({ kind }) => kind !== 'class'), ...this.#variants];
    if (named.length === 0) return '';
    const { name } = this.#one(named);
    const start = this.#one(['', 'export ']);
    const fields = new Map(FIELDS.slice(0, 1 + this.#choose(3)).map((field) => [field, this.#type(1, null)]));
    const written = [...fields].map(([field, type]) => [field, this.#written(type)] as const);
    if (this.#choose(3) === 2) {
      const type = this.#type(1, null);
      inReach.push({ text: name, type: { is: 'maker', of: type } });
      return `${start}function ${name}(): ${this.#written(type)} {\n  return given();\n}\n`;
    }
    inReach.push({ text: name, type: { is: 'literal', fields } });
    if (this.#choose(2) === 1)
      return `${start}namespace ${name} {\n${written.map(([field, type]) => `  export const ${field} = given<${type}>();\n`).join('')}}\n`;
    return `${start}const ${name} = {\n${written.map(([field, type]) => `  ${field}: given<${type}>(),\n`).join('')}};\n`;
  }

  #function(everywhere: readonly Value[]): string {
    const parameters = Array.from({ length: 1 + this.#choose(3) }, () => {
      const type = this.#type(2, null);
      return { text: this.#name('given'), type };
    });
    const list = parameters.map(({ text, type }) => `${text}: ${this.#written(type)}`).join(', ');
    const body = this.#statements([...everywhere, ...parameters], 2 + this.#choose(5), '  ', 0);
    return `export async function ${this.#name('run')}(${list}) {\n${body}}\n`;
  }

  #statements(known: Value[], count: number, indent: string, depth: number): string {
    let text = '';
    const add = (line: string): void => void (text += `${indent}${line}\n`);
    const inside = (more: Value[]): string =>
      `{\n${this.#statements([...known, ...more], 1 + this.#choose(2), `${indent}  `, depth + 1)}${indent}}`;
    for (; count > 0; count--) {
      const value = this.#value(known, this.#choose(5));
      const { type } = value;
      const pick = this.#choose(4);
      if (this.#choose(6) === 5) {
        known.push(this.#longWay(value, add, inside));
        continue;
      }
      if (pick === 0 || depth > 2) {
        const name = this.#name('it');
        add(`const ${name} = ${value.text};`);
        known.push({ text: name, type });
        if (type.is === 'object') this.#useField(name, type.shape, add);
        continue;
      }
      if (type.is === 'object' || type.is === 'literal') {
        const fields = [...(type.is === 'object' ? this.#fields(type.shape) : type.fields)];
        const taken = fields.filter(() => this.#choose(2) === 0).slice(0, 3);
        const parts = taken.map(([field, of]) => {
          const name = this.#name('part');
          known.push({ text: name, type: of });
          return `${field}: ${name}`;
        });
        if (parts.length > 0) add(`const { ${parts.join(', ')} } = ${value.text};`);
        else add(`void ${value.text};`);
      } else if (type.is === 'pair') {
        const [first, second] = [this.#name('left'), this.#name('right')];
        add(`const [${first}, ${second}] = ${value.text};`);
        known.push({ text: first, type: type.first }, { text: second, type: type.second });
      } else if (type.is === 'array' || type.is === 'set') {
        const one = this.#name('one');
        if (type.is === 'array' && pick === 1)
          add(`${value.text}.forEach(async (${one}) => ${inside([{ text: one, type: type.of }])});`);
        else add(`for (const ${one} of ${value.text}) ${inside([{ text: one, type: type.of }])}`);
      } else if (type.is === 'map') {
        const [key, one] = [this.#name('key'), this.#name('one')];
        if (pick === 1)
          add(
            `for (const [${key}, ${one}] of ${value.text}) ${inside([
              { text: one, type: type.of },
              { text: key, type: { is: 'string' } },
            ])}`,
          );
        else add(`for (const ${one} of ${value.text}.values()) ${inside([{ text: one, type: type.of }])}`);
      } else if (type.is === 'maybe') {
        const name = this.#name('maybe');
        add(`const ${name} = ${value.text};`);
        add(`if (${name}${pick === 1 ? '' : ' !== undefined'}) ${inside([{ text: name, type: type.of }])}`);
        if (pick === 3 && depth === 0) {
          add(`if (!${name}) return;`);
          known.push({ text: name, type: type.of });
          // What the test says about a constant, it says about the name in it too.
          if (/^\w+$/.test(value.text)) known.push({ text: value.text, type: type.of });
        }
      } else if (type.is === 'choice') {
        const name = this.#name('choice');
        add(`const ${name} = ${value.text};`);
        const { cases } = type.choice;
        const partOf = ({ fields }: Choice['cases'][number]): Value[] =>
          [...fields].map(([field, of]) => ({ text: `${name}.${field}`, type: of }));
        if (pick === 1) {
          const one = this.#one(cases);
          add(`if (${name}.kind === '${one.kind}') ${inside(partOf(one))}`);
        } else {
          add(`switch (${name}.kind) {`);
          for (const one of cases) {
            add(`  case '${one.kind}':`);
            for (const { text: field } of partOf(one)) add(`    void ${field};`);
            add('    break;');
          }
          add('}');
        }
      } else {
        const name = this.#name('it');
        add(`const ${name} = ${value.text};`);
        known.push({ text: name, type });
      }
    }
    return text;
  }

  /** Hands a value on through statements that give it its type only as a whole. */
  #longWay({ text, type }: Value, add: (line: string) => void, inside: (more: Value[]) => string): Value {
    const [name, other] = [this.#name('it'), this.#name('Local')];
    switch (this.#choose(4)) {
      case 0: {
        const list = this.#name('list');
        add(`const ${list} = [];`);
        add(this.#choose(2) === 0 ? `${list}.push(${text});` : `${list}[0] = ${text};`);
        // Inside a function the compiler does not know yet what the list will hold.
        add(`const ${name} = ${list};`);
        return { text: name, type: { is: 'array', of: type } };
      }
      case 1: {
        add(`const ${name} = ${text};`);
        const check = this.#callback(type);
        add(`class ${other} extends Base<${this.#written(type)}> {`);
        add(`  constructor() {\n super({ of: ${name}, check: ${check.text} });\n }`);
        add('}');
        return { text: `new ${other}().of`, type };
      }
      case 2:
        add(`class ${other} {`);
        add(`  constructor(readonly held: ${this.#written(type)}) {}`);
        add('  take() {\n return this.held;\n }');
        add('}');
        add(`const ${name} = new ${other}(${text});`);
        return { text: `${name}.take()`, type };
      default: {
        const one = this.#name('one');
        add(`for await (const ${one} of [${text}]) ${inside([{ text: one, type: awaited(type) }])}`);
        add(`const ${name} = ${text};`);
        return { text: name, type };
      }
    }
  }

  #useField(name: string, shape: Shape, add: (line: string) => void): void {
    const [field] = this.#fields(shape).keys();
    if (field) add(`void ${name}.${field};`);
  }

  /** Something known, or a value from nowhere, with a number of steps taken from it. */
  #value(known: readonly Value[], steps: number): Value {
    let value: Value;
    if (known.length > 0 && this.#choose(4) !== 3) value = known[known.length - 1 - this.#choose(known.length)]!;
    else {
      const type = this.#type(2, null);
      value = { text: `given<${this.#written(type)}>()`, type };
    }
    for (; steps > 0; steps--) value = this.#step(value, known);
    return value;
  }

  /** One thing people do with a value of this type. */
  #step(value: Value, known: readonly Value[]): Value {
    const options = [...this.#ownSteps(value), ...(this.#choose(3) === 2 ? this.#anySteps(value, known) : [])];
    return options.length > 0 ? this.#one(options)() : value;
  }

  /** A function of one value: `(one) => one.next`. */
  #callback(type: Type): Value {
    const one = this.#name('one');
    this.#plain++;
    const inside = this.#value([{ text: one, type }], 1 + this.#choose(2));
    this.#plain--;
    if (this.#choose(4) === 3) return { text: `(${one}) => {\n return ${inside.text};\n }`, type: inside.type };
    return { text: `(${one}) => ${inside.text}`, type: inside.type };
  }

  #ownSteps({ text, type }: Value): Array<() => Value> {
    const field =
      (from: string, [name, of]: readonly [string, Type]) =>
      (): Value => ({
        text: `${from}.${name}`,
        type: of,
      });
    switch (type.is) {
      case 'object': {
        const { shape } = type;
        const methods = [...this.#members(shape)].filter(([name]) => (METHODS as readonly string[]).includes(name));
        return [
          ...[...this.#fields(shape)].map((entry) => field(text, entry)),
          ...methods.map(
            ([name, of]) =>
              (): Value => ({ text: `${text}.${name}()`, type: of }),
          ),
          ...[...this.#fields(shape)].slice(0, 1).map(
            ([name, of]) =>
              (): Value => ({
                text: this.#choose(2) === 0 ? `pick(${text}, '${name}')` : `${text}['${name}']`,
                type: of,
              }),
          ),
        ];
      }
      case 'literal':
        return [...type.fields].map((entry) => field(text, entry));
      case 'choice':
        return [() => ({ text: `${text}.kind`, type: { is: 'string' } })];
      case 'partial': {
        const fields = type.of.is === 'object' ? [...this.#fields(type.of.shape)] : [];
        return fields.map(([name, of]) => () => ({ text: `${text}.${name}!`, type: withoutMaybe(of) }));
      }
      case 'array': {
        const { of } = type;
        return [
          () => ({ text: `${text}[0]!`, type: withoutMaybe(of) }),
          () => {
            const change = this.#callback(of);
            return { text: `${text}.map(${change.text})`, type: { is: 'array', of: change.type } };
          },
          () => ({ text: `${text}.filter((${this.#name('one')}) => given<boolean>())`, type }),
          () => ({ text: `${text}.find(${this.#callback(of).text})!`, type: withoutMaybe(of) }),
          () => ({ text: `${text}.at(-1)!`, type: withoutMaybe(of) }),
          () => ({ text: `firstOf(${text})!`, type: withoutMaybe(of) }),
          () => ({ text: `[...${text}]`, type }),
          () => ({ text: `[...(${text} as Iterable<${this.#written(of)}>)]`, type }),
          () => ({ text: `${text}.filter(isDefined)`, type: { is: 'array', of: withoutMaybe(of) } }),
          () => ({ text: `${text}.map(same)`, type }),
          () => ({ text: `${text}.map(Box.of)`, type: { is: 'array', of: { is: 'box', of } } }),
          () => ({ text: `[...${text}].sort(compareBy(${this.#callback(of).text}))`, type }),
          () => ({ text: `new Chain(${text}).first()`, type: of }),
          () => ({ text: `${text}.slice(1)`, type }),
          () => ({ text: `new Set(${text})`, type: { is: 'set', of } }),
          () => ({ text: `Promise.all(${text})`, type: { is: 'promise', of: { is: 'array', of: awaited(of) } } }),
          () => {
            const change = this.#callback(of);
            return {
              text: `${text}.flatMap((all) => [all].map(${change.text}))`,
              type: { is: 'array', of: change.type },
            };
          },
          () => {
            const key = this.#callback(of);
            return {
              text: `[...groupBy(${text}, ${key.text}).values()]`,
              type: { is: 'array', of: { is: 'array', of } },
            };
          },
          () => {
            const start = this.#value([], 0);
            return {
              text: `${text}.reduce((sum, ${this.#name('one')}) => sum, ${start.text})`,
              type: start.type,
            };
          },
        ];
      }
      case 'promise': {
        const then = (): Value => {
          const change = this.#callback(type.of);
          return { text: `${text}.then(${change.text})`, type: { is: 'promise', of: awaited(change.type) } };
        };
        if (this.#plain > 0) return [then];
        return [
          () => ({ text: `(await ${text})`, type: type.of }),
          then,
          () => ({ text: `(await retry(async () => ${text}))`, type: type.of }),
          () => ({
            text: `(await Promise.all([${text}, 1 as number]))`,
            type: { is: 'pair', first: type.of, second: { is: 'number' } },
          }),
        ];
      }
      case 'map':
        return [
          () => ({ text: `${text}.get('key')!`, type: withoutMaybe(type.of) }),
          () => ({ text: `[...${text}.values()]`, type: { is: 'array', of: type.of } }),
          () => ({
            text: `[...${text}]`,
            type: { is: 'array', of: { is: 'pair', first: { is: 'string' }, second: type.of } },
          }),
          () => ({ text: `Array.from(${text}.values())`, type: { is: 'array', of: type.of } }),
        ];
      case 'set':
        return [
          () => ({ text: `[...${text}]`, type: { is: 'array', of: type.of } }),
          () => ({ text: `Array.from(${text})`, type: { is: 'array', of: type.of } }),
        ];
      case 'maybe': {
        const inside = type.of;
        const fields = inside.is === 'object' ? [...this.#fields(inside.shape)] : [];
        return [
          // In `a?.b!.c` the whole chain still ends where `a` is missing.
          () => ({ text: text.includes('?.') ? `(${text})!` : `${text}!`, type: inside }),
          () => ({ text: `(${text} ?? given<${this.#written(inside)}>())`, type: inside }),
          ...(inside.is === 'object' && fields.length === this.#members(inside.shape).size && fields.length > 0
            ? [
                () => {
                  const parts = fields.map(([name, of]) => `${name}: given<${this.#written(of)}>()`);
                  return { text: `(${text} ?? { ${parts.join(', ')} })`, type: inside };
                },
              ]
            : []),
          ...fields.map(([name, of]) => () => ({
            text: `${text}?.${name}`,
            type: of.is === 'maybe' || of.is === 'partial' ? of : ({ is: 'maybe', of } as const),
          })),
        ];
      }
      case 'maker':
        return [() => ({ text: `${text}()`, type: type.of })];
      case 'record':
        return [
          () => ({ text: `${text}['key']!`, type: withoutMaybe(type.of) }),
          () => ({ text: `Object.values(${text})`, type: { is: 'array', of: type.of } }),
          () => ({
            text: `Object.entries(${text})`,
            type: { is: 'array', of: { is: 'pair', first: { is: 'string' }, second: type.of } },
          }),
          () => {
            const change = this.#callback(type.of);
            return { text: `mapValues(${text}, ${change.text})`, type: { is: 'record', of: change.type } };
          },
        ];
      case 'box':
        return [
          () => ({ text: `${text}.held`, type: type.of }),
          () => ({ text: `${text}.list`, type: { is: 'array', of: type.of } }),
          () => {
            const change = this.#callback(type.of);
            return { text: `${text}.change(${change.text})`, type: { is: 'box', of: change.type } };
          },
        ];
      case 'pair':
        return [() => ({ text: `${text}[0]`, type: type.first }), () => ({ text: `${text}[1]`, type: type.second })];
      default:
        return [];
    }
  }

  #anySteps({ text, type }: Value, known: readonly Value[]): Array<() => Value> {
    return [
      () => ({ text: `same(${text})`, type }),
      () => {
        const change = this.#callback(type);
        return { text: `apply(${text}, ${change.text})`, type: change.type };
      },
      () => {
        const change = this.#callback(type);
        return { text: `(${change.text})(${text})`, type: change.type };
      },
      () => {
        const run = this.#callback(type);
        const done = this.#choose(2) === 0 ? '' : `, done: ${this.#callback(run.type).text}`;
        const fields = new Map([
          ['input', type],
          ['result', run.type],
        ]);
        return { text: `task({ input: ${text}, run: ${run.text}${done} })`, type: { is: 'literal', fields } };
      },
      () => ({ text: `each(${text}, ${this.#callback(type).text})`, type }),
      () => ({ text: `each(${text}, [${this.#callback(type).text}])`, type: { is: 'array', of: type } }),
      () => ({ text: `slots(${text})[${this.#one(['Slot.Left', 'mark', 'word'])}]`, type }),
      () => ({ text: `slots(${text}).word`, type }),
      () => ({ text: `slots(${text})[Slot.Third]`, type: { is: 'array', of: type } }),
      () => ({ text: `slots(${text})[Slot.Fourth]()`, type }),
      () => ({ text: `Box.of(${text})`, type: { is: 'box', of: type } }),
      () => ({ text: `new Box(${text})`, type: { is: 'box', of: type } }),
      () => ({ text: `[${text}]`, type: { is: 'array', of: type } }),
      () => ({ text: `(given<boolean>() ? ${text} : ${text})`, type }),
      () => {
        const name = this.#one(FIELDS);
        const other = this.#one(FIELDS);
        const second = this.#value(known, 1);
        const fields = new Map<string, Type>([[name, type]]);
        if (other === name) return { text: `({ ${name}: ${text} })`, type: { is: 'literal', fields } };
        fields.set(other, second.type);
        return { text: `({ ${name}: ${text}, ${other}: ${second.text} })`, type: { is: 'literal', fields } };
      },
      () => ({ text: text.includes('await ') ? `(${text})` : `(() => ${text})()`, type }),
      () => ({ text: `(${text} satisfies unknown)`, type }),
      // The second value stands there for nothing, unless the first can be undefined.
      ...(type.is === 'maybe' || type.is === 'partial'
        ? []
        : [() => ({ text: `(${text} ?? (${this.#value(known, 1).text}))`, type })]),
    ];
  }
}

const withoutMaybe = (type: Type): Type => (type.is === 'maybe' ? type.of : type);
const awaited = (type: Type): Type => (type.is === 'promise' ? type.of : type);
