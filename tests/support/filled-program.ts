import fc from 'fast-check';
import type { Files } from './project.js';

/**
 * Random programs that write values out for types that are declared elsewhere: `{ id: 'x', next: { … } }` in every
 * place where a type is wanted. The same few names are used for the properties of every type, so that a key ends up at
 * the wrong declaration as soon as somebody is wrong about which type the value is for.
 */
export const filledPrograms: fc.Arbitrary<{ files: Files }> = fc
  .array(fc.nat(9_999), { minLength: 40, maxLength: 300, size: 'max' })
  .map((choices) => ({ files: new Writer(choices).project() }))
  .map((program) => Object.assign(program, { [fc.toStringMethod]: () => shown(program.files) }));

const shown = (files: Files): string =>
  Object.entries(files)
    .filter(([path]) => path !== KIT_PATH)
    .map(([path, text]) => `// ${path}\n${text}`)
    .join('\n');

type Type =
  | { is: 'string' | 'number' | 'boolean' }
  | { is: 'shape'; shape: Shape }
  | { is: 'choice'; choice: Choice }
  | { is: 'list' | 'promise' | 'maybe' | 'maker' | 'record' | 'box' | 'partial'; of: Type }
  | { is: 'pair'; first: Type; second: Type };

interface Shape {
  name: string;
  kind: 'interface' | 'alias' | 'class';
  parent: Shape | null;
  fields: Map<string, Field>;
}
interface Field {
  type: Type;
  optional: boolean;
}
/** A union whose members are told apart by a property that holds another literal in each. */
interface Choice {
  name: string;
  tag: 'kind' | 'ok' | 'slot';
  cases: Array<{ tag: string; fields: Map<string, Field> }>;
}

const FIELDS = ['id', 'name', 'value', 'items', 'next', 'owner'] as const;
const KIT_PATH = 'src/kit.ts';
const TAGS = {
  kind: ["'left'", "'right'", "'both'"],
  ok: ['true', 'false'],
  slot: ['Slot.First', 'Slot.Second', 'Slot.Third'],
} as const;
const KIT = `export declare function given<T>(): T;
export enum Slot {
  First = 'first',
  Second = 'second',
  Third = 3,
}
export const into = <T>(like: T, value: NoInfer<T>): T => (given<boolean>() ? like : value);
export const keep = <const T>(value: T): T => value;
export const run = <T>(work: () => T): T => work();
export function make<P extends object>(type: (props: P) => unknown, props: P & { key?: string }, ...rest: unknown[]): P {
  return rest.length > 0 ? props : (type(props), props);
}
export function follow<T, R>(options: { state: T; change: (state: T) => Partial<T>; done?: (state: T) => R }): T {
  return { ...options.state, ...options.change(options.state) };
}
export class Box<T> {
  constructor(readonly held: T) {}
  static of<U>(value: U): Box<U> {
    return new Box(value);
  }
}
/** What a container hands in by itself. */
export interface Service {
  readonly serviceOf: undefined;
}
export type Leading<A extends unknown[]> = A extends [] ? [] : A extends [...infer F, Service] ? Leading<F> : A;
export declare function create<C extends new (...args: never[]) => unknown>(
  maker: C,
  ...rest: Leading<ConstructorParameters<C>>
): InstanceType<C>;
declare const label: unique symbol;
export type Labelled<K, V> = K & { [label]: V };
export type LabelOf<Q, K> = K extends Labelled<unknown, infer V> ? V : Q;
export declare class Store {
  set<Q = unknown, K extends readonly unknown[] = readonly unknown[], V = LabelOf<Q, K>>(
    key: K,
    change: NoInfer<V> | ((before: NoInfer<V> | undefined) => NoInfer<V> | undefined),
  ): V | undefined;
  stub<T>(like: T, some: Partial<NoInfer<T>>): T;
  stub<T, V>(like: T, name: string, value: V): V;
}
/** Describes a type with values, which is then the only place where its properties are written. */
export declare abstract class Schema<out O = unknown> {
  readonly made: O;
  absent(): Absent<this>;
}
export declare class Absent<S extends Schema> extends Schema<S['made'] | undefined> {}
export declare class Listed<S extends Schema> extends Schema<Array<S['made']>> {
  readonly element: S;
}
export declare class Filled<F extends Record<string, Schema>> extends Schema<{ [K in keyof F]: F[K]['made'] }> {
  readonly fields: F;
  with<M extends Record<string, Schema>>(more: M): Filled<Omit<F, keyof M> & M>;
}
export declare const schema: {
  text(options?: { value?: number; name?: string }): Schema<string>;
  list<S extends Schema>(of: S, options?: { value?: number }): Listed<S>;
  object<F extends Record<string, Schema>>(fields: F, options?: { name?: string }): Filled<F>;
};
export type Made<S extends Schema> = S['made'];
`;
const KIT_NAMES = [
  ...KIT.matchAll(/^export (?:declare )?(?:async )?(?:const|function|enum|interface|class|type) (\w+)/gm),
].map(([, name]) => name!);

/** Where elements in JSX get their types from: declared for everyone, or by a package that names itself for everyone. */
const ELEMENTS = `    interface Element {
      readonly made: true;
    }
    interface IntrinsicElements {
      box: { id?: string; name?: string; value?: number; next?: { id: string } };
    }`;
const JSX_FILES: Files[] = [
  { 'src/elements.d.ts': `export {};\ndeclare global {\n  namespace JSX {\n${ELEMENTS}\n  }\n}\n` },
  {
    'src/react.d.ts': `export = React;\nexport as namespace React;\ndeclare namespace React {\n  namespace JSX {\n${ELEMENTS}\n  }\n}\n`,
  },
];

/** Turns a list of numbers into a program. When the list runs out everything is the first option, which is the simplest. */
class Writer {
  readonly #choices: readonly number[];
  #at = 0;
  #names = 0;
  readonly #shapes: Shape[] = [];
  readonly #variants: Choice[] = [];
  /** What `described.ts` declares, by name. */
  readonly #descriptions = new Map<string, string>();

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
    for (let left = 2 + this.#choose(4); left > 0; left--) {
      const kind = this.#one(['interface', 'alias', 'class'] as const);
      const parents = this.#shapes.filter((one) => one.kind === kind && kind !== 'alias');
      const parent = parents.length > 0 && this.#choose(3) === 1 ? this.#one(parents) : null;
      this.#shapes.push({ name: this.#name('Shape'), kind, parent, fields: new Map() });
    }
    for (let left = 1 + this.#choose(2); left > 0; left--) {
      const tag = this.#one(['kind', 'ok', 'slot'] as const);
      const cases = TAGS[tag].slice(0, 2 + this.#choose(2)).map((each) => ({ tag: each, fields: new Map() }));
      this.#variants.push({ name: this.#name('Choice'), tag, cases });
    }
    for (const { parent, fields } of this.#shapes) this.#fill(fields, this.#fieldsOf(parent));
    for (const { cases } of this.#variants) for (const { fields } of cases) this.#fill(fields, new Map());

    const uses = Array.from({ length: 3 + this.#choose(8) }, () => this.#use()).join('\n');
    const views = Array.from({ length: 1 + this.#choose(4) }, () => this.#view()).join('\n');
    return {
      [KIT_PATH]: KIT,
      ...this.#one(JSX_FILES),
      'src/types.ts': importing([...this.#shapes.map(shapeText), ...this.#variants.map(choiceText)].join('\n'), {
        './kit': KIT_NAMES,
      }),
      'src/described.ts': importing([...this.#descriptions.values()].join('\n'), { './kit': KIT_NAMES }),
      'src/uses.ts': importing(uses, { ...this.#modules(), './described': [...this.#descriptions.keys()] }),
      'src/views.tsx': importing(views, this.#modules()),
    };
  }

  #modules(): Record<string, string[]> {
    return { './kit': KIT_NAMES, './types': [...this.#shapes, ...this.#variants].map(({ name }) => name) };
  }

  #fill(fields: Map<string, Field>, taken: ReadonlyMap<string, Field>): void {
    for (const name of FIELDS)
      if (!taken.has(name) && this.#choose(5) < 3)
        fields.set(name, { type: this.#type(2), optional: this.#choose(4) === 1 });
    if (fields.size + taken.size === 0) fields.set('id', { type: { is: 'string' }, optional: false });
  }

  #fieldsOf(shape: Shape | null): Map<string, Field> {
    return shape ? new Map([...this.#fieldsOf(shape.parent), ...shape.fields]) : new Map();
  }

  #type(depth: number): Type {
    const pick = this.#choose(depth > 0 ? 14 : 5);
    if (pick < 2) return { is: 'shape', shape: this.#one(this.#shapes) };
    if (pick === 2) return { is: 'choice', choice: this.#one(this.#variants) };
    if (pick < 5) return { is: this.#one(['string', 'number', 'boolean'] as const) };
    if (pick === 5) return { is: 'pair', first: this.#type(depth - 1), second: this.#type(depth - 1) };
    if (pick === 6) return { is: 'partial', of: { is: 'shape', shape: this.#one(this.#shapes) } };
    const is = (['list', 'list', 'promise', 'maybe', 'maker', 'record', 'box'] as const)[pick - 7]!;
    const of = this.#type(depth - 1);
    if ((is === 'maybe' || is === 'promise') && of.is === is) return of;
    return { is, of };
  }

  /** A type that has properties to write out. */
  #wanted(): Type {
    const plain: Type =
      this.#choose(3) === 2
        ? { is: 'choice', choice: this.#one(this.#variants) }
        : { is: 'shape', shape: this.#one(this.#shapes) };
    return this.#choose(3) === 2 ? { is: 'list', of: plain } : plain;
  }

  // Values

  #value(type: Type, depth: number): string {
    if (depth <= 0 || this.#choose(9) === 8) return `given<${written(type)}>()`;
    if (this.#choose(9) === 8)
      return `(given<boolean>() ? ${this.#value(type, depth - 1)} : ${this.#value(type, depth - 1)})`;
    const inner = (of: Type): string => this.#value(of, depth - 1);
    switch (type.is) {
      case 'string':
        return "'some'";
      case 'number':
        return '1';
      case 'boolean':
        return 'true';
      case 'shape':
        return this.#literal([...this.#fieldsOf(type.shape)], type, depth);
      case 'partial':
        return type.of.is === 'shape'
          ? this.#literal(
              [...this.#fieldsOf(type.of.shape)].map(([name, field]) => [name, { ...field, optional: true }]),
              type,
              depth,
            )
          : inner(type.of);
      case 'choice': {
        const one = this.#one(type.choice.cases);
        return this.#literal([...one.fields], null, depth, `${type.choice.tag}: ${one.tag}`);
      }
      case 'list':
        return this.#one([
          () => `[${inner(type.of)}]`,
          () => `[${inner(type.of)}, ${inner(type.of)}]`,
          () => `[1, 2].map(() => (${inner(type.of)}))`,
          () => `Array.from({ length: 2 }, () => (${inner(type.of)}))`,
          // What is a list itself would be taken apart.
          ...(['shape', 'choice', 'partial', 'string'].includes(type.of.is)
            ? [() => `[1, 2].flatMap((one) => {\n if (one === 1) return [];\n return ${inner(type.of)};\n })`]
            : []),
        ])();
      case 'pair':
        return `[${inner(type.first)}, ${inner(type.second)}]`;
      case 'promise':
        return `Promise.resolve(${inner(type.of)})`;
      case 'maybe':
        return this.#choose(4) === 3 ? 'undefined' : inner(type.of);
      case 'maker':
        return this.#choose(2) === 0 ? `() => (${inner(type.of)})` : `() => {\n return ${inner(type.of)};\n }`;
      case 'record':
        return `{ first: ${inner(type.of)}, second: ${inner(type.of)} }`;
      case 'box':
        return this.#choose(2) === 0 ? `new Box(${inner(type.of)})` : `Box.of(${inner(type.of)})`;
    }
  }

  #literal(fields: ReadonlyArray<[string, Field]>, whole: Type | null, depth: number, tag?: string): string {
    const parts = tag === undefined ? [] : [tag];
    const outside: string[] = [];
    const handed: string[] = [];
    // `{ ...given, some: 'new' }`
    const rest = whole !== null && this.#choose(4) === 3;
    if (rest) parts.push(`...given<${written(whole)}>()`);
    for (const [name, { type, optional }] of fields) {
      if ((rest || optional) && this.#choose(2) === 0) continue;
      const text = this.#value(type, depth - 1);
      switch (this.#choose(8)) {
        case 7:
          outside.push(`${name}: ${written(type)}`);
          handed.push(text);
          parts.push(name);
          break;
        case 6:
          parts.push(this.#choose(2) === 0 ? `'${name}': ${text}` : `['${name}']: ${text}`);
          break;
        case 5:
          if (type.is === 'maker') parts.push(`${name}() {\n return ${this.#value(type.of, depth - 1)};\n }`);
          else if (optional) parts.push(`...(given<boolean>() ? { ${name}: ${text} } : {})`);
          else parts.push(`${name}: ${text}`);
          break;
        default:
          parts.push(`${name}: ${text}`);
      }
    }
    const literal = parts.length > 0 ? `{ ${parts.join(', ')} }` : '{}';
    return outside.length > 0
      ? `((${outside.join(', ')}) => (${literal}))(${handed.join(', ')})`
      : `${literal.startsWith('{') ? literal : `(${literal})`}`;
  }

  // Places

  /** One place that wants a value of some type, and the value. */
  #use(): string {
    const type = this.#wanted();
    const as = written(type);
    const name = this.#name('made');
    const value = (): string => this.#value(type, 3);
    const takes = this.#name('Taker');
    return this.#one([
      () => `export const ${name}: ${as} = ${value()};`,
      () => `export const ${name} = into(given<${as}>(), ${value()});`,
      () => `export function ${name}(): ${as} {\n return ${value()};\n}`,
      () => `export async function ${name}(): Promise<${as}> {\n return ${value()};\n}`,
      () => `export function* ${name}(): Generator<${as}> {\n yield ${value()};\n}`,
      () => `export const ${name} = ${value()} satisfies ${as};`,
      () => `export const ${name} = given<${as} | undefined>() ?? ${value()};`,
      () => `export let ${name} = given<${as}>();\n${name} = ${value()};`,
      () =>
        `declare function ${takes}<T extends ${as}>(value: T): T;\nexport const ${name} = ${takes}(${this.#value(type, 2)});`,
      () => `export const ${name} = make((props: ${as}) => props, ${value()});`,
      () => `export const ${name}: ${as} = run(() => (${value()}));`,
      () => `export const ${name} = new Store().set<${as}>(['key'], (before) => before && (${value()}));`,
      () =>
        [
          `class ${takes} {`,
          `  constructor(readonly held: ${as}, readonly one: Service, readonly two: Service) {}`,
          '}',
          this.#choose(2) === 0 ? `export const ${name} = create(${takes}, ${value()});` : this.#below(takes, value()),
        ].join('\n'),
      () => `export const ${name} = follow({ state: given<${as}>(), change: (state) => state, done: () => 1 });`,
      () => `export function ${name}({ held = ${value()} }: { held?: ${as} }) {\n return held;\n}`,
      () => `export const { held: ${name} = ${value()} } = given<{ held?: ${as} }>();`,
      () => `export const [${name} = ${value()}] = given<${as}[]>();`,
      () => this.#takenApart(name),
      () => this.#choiceUse(name),
      () => this.#changed(name),
      () => this.#described(name),
    ])();
  }

  /**
   * A type described by nested calls, names that can only be followed through all of them, and a value for it. The
   * description may be in a file of its own, much shorter than this one.
   */
  #described(name: string): string {
    const description = this.#name('description');
    const reads: string[] = [];
    // Each gives the text of the description and of a value for it.
    const object = (depth: number, from: string, schema: string): [string, string] => {
      const names = FIELDS.filter(() => this.#choose(3) < 2);
      const fields = (names.length > 0 ? names : FIELDS.slice(0, 1)).map((field) => {
        const [read, part] = [`${from}.${field}`, `${schema}.fields.${field}`];
        reads.push(read, part);
        return [field, ...(field === 'items' ? list(depth, read, part) : plain(depth, read, part))] as const;
      });
      const options = this.#choose(4) === 3 ? ", { name: 'some' }" : '';
      return [
        `schema.object({ ${fields.map(([field, text]) => `${field}: ${text}`).join(', ')} }${options})`,
        `{ ${fields.map(([field, , value]) => `${field}: ${value}`).join(', ')} }`,
      ];
    };
    const plain = (depth: number, from: string, schema: string): [string, string] =>
      depth > 0 && this.#choose(3) === 1
        ? object(depth - 1, from, schema)
        : [this.#one(['schema.text()', 'schema.text({ value: 1 })', 'schema.text().absent()']), "'some'"];
    const list = (depth: number, from: string, schema: string): [string, string] => {
      const [text, value] = plain(depth, `${from}[0]!`, `${schema}.element`);
      return [`schema.list(${text}${this.#choose(4) === 3 ? ', { value: 1 }' : ''})`, `[${value}]`];
    };
    const [text, value] = object(3, 'from', description);
    const whole = `export const ${description} = ${text};`;
    const isElsewhere = this.#choose(2) === 1;
    if (isElsewhere) this.#descriptions.set(description, whole);
    return [
      ...(isElsewhere ? [] : [whole]),
      `export const ${name} = (from: Made<typeof ${description}>) => [${reads.join(', ')}];`,
      `export const ${this.#name('made')}: Made<typeof ${description}> = ${value};`,
    ].join('\n');
  }

  /** Puts the properties of a value into variables that are there already. */
  #takenApart(name: string): string {
    const shape = this.#one(this.#shapes);
    const variables = new Set<string>();
    const pattern = (of: Shape, depth: number): string => {
      const parts = [...this.#fieldsOf(of)].flatMap(([field, { type, optional }]) => {
        if (this.#choose(3) === 2) return [];
        const absent = this.#choose(3) === 2 ? ` = ${this.#value(type, 2)}` : '';
        // What may be missing cannot be taken apart further.
        if (type.is === 'shape' && depth > 0 && (!optional || absent))
          return [`${field}: ${pattern(type.shape, depth - 1)}${absent}`];
        const variable = this.#choose(2) === 0 ? field : this.#name('part');
        variables.add(variable);
        return [`${variable === field ? field : `${field}: ${variable}`}${absent}`];
      });
      return `{ ${parts.join(', ')} }`;
    };
    const whole = pattern(shape, 2);
    const taken = this.#one([
      `(${whole} = given<${shape.name}>());`,
      `[${whole}] = given<${shape.name}[]>();`,
      `for (${whole} of given<${shape.name}[]>()) void 0;`,
    ]);
    return [
      `export function ${name}() {`,
      ...[...variables].map((variable) => ` let ${variable}: any;`),
      ` ${taken}`,
      ` return [${[...variables].join(', ')}];`,
      '}',
    ].join('\n');
  }

  /** A class that takes over the constructor of another one. */
  #below(above: string, value: string): string {
    const name = this.#name('Below');
    const made =
      this.#choose(2) === 0 ? `create(${name}, ${value})` : `new ${name}(${value}, given<Service>(), given<Service>())`;
    return `class ${name} extends ${above} {\n  more = 1;\n}\nexport const ${this.#name('made')} = ${made};`;
  }

  /** One member of a union, asked for by what tells it apart. */
  #choiceUse(name: string): string {
    const choice = this.#one(this.#variants);
    const one = this.#one(choice.cases);
    const value = this.#literal([...one.fields], null, 3, `${choice.tag}: ${one.tag}`);
    return `export const ${name}: Extract<${choice.name}, { ${choice.tag}: ${one.tag} }> = ${value};`;
  }

  /** `list.map((one) => (one.id === id ? { ...one, name } : one))` */
  #changed(name: string): string {
    const shape = this.#one(this.#shapes);
    const fields = [...this.#fieldsOf(shape)].filter(() => this.#choose(2) === 0);
    const parts = fields.map(([field, { type }]) => `, ${field}: ${this.#value(type, 1)}`).join('');
    const changed = `{ ...one${parts} }`;
    const body = this.#choose(2) === 0 ? `(${changed})` : `(given<boolean>() ? ${changed} : one)`;
    return `export const ${name}: ${shape.name}[] = given<${shape.name}[]>().map((one) => ${body});`;
  }

  /** The same in JSX. */
  #view(): string {
    const shape = this.#one(this.#shapes);
    const [view, name] = [this.#name('View'), this.#name('shown')];
    const fields = [...this.#fieldsOf(shape)].filter(([, { optional }]) => !optional || this.#choose(2) === 0);
    const attributes = fields.map(([field, { type }]) => {
      if (type.is === 'boolean' && this.#choose(2) === 0) return field;
      if (type.is === 'string' && this.#choose(2) === 0) return `${field}="some"`;
      return `${field}={${this.#value(type, 2)}}`;
    });
    if (this.#choose(4) === 3) attributes.push(`{...given<Partial<${shape.name}>>()}`);
    return [
      `const ${view} = (${this.#choose(2) === 0 ? 'props' : `{ ...props }`}: ${shape.name}) => (props ? <box id="some" /> : null);`,
      `export const ${name} = <${view} ${attributes.join(' ')} />;`,
      `export const ${name}Box = <box id="some" value={1} next={{ id: 'some' }} />;`,
    ].join('\n');
  }
}

function written(type: Type): string {
  switch (type.is) {
    case 'shape':
      return type.shape.name;
    case 'choice':
      return type.choice.name;
    case 'list':
      return `Array<${written(type.of)}>`;
    case 'promise':
      return `Promise<${written(type.of)}>`;
    case 'maybe':
      return type.of.is === 'maker' ? `(${written(type.of)}) | undefined` : `${written(type.of)} | undefined`;
    case 'maker':
      return `() => ${written(type.of)}`;
    case 'record':
      return `Record<string, ${written(type.of)}>`;
    case 'box':
      return `Box<${written(type.of)}>`;
    case 'partial':
      return `Partial<${written(type.of)}>`;
    case 'pair':
      return `[${written(type.first)}, ${written(type.second)}]`;
    default:
      return type.is;
  }
}

const fieldsText = (fields: ReadonlyMap<string, Field>, sure: string): string[] =>
  [...fields].map(([name, { type, optional }]) => `${name}${optional ? '?' : sure}: ${written(type)};`);

function shapeText({ name, kind, parent, fields }: Shape): string {
  const lines = fieldsText(fields, kind === 'class' ? '!' : '').map((line) => `  ${line}\n`);
  if (kind === 'alias') return `export type ${name} = {\n${lines.join('')}};\n`;
  return `export ${kind} ${name}${parent ? ` extends ${parent.name}` : ''} {\n${lines.join('')}}\n`;
}

const choiceText = ({ name, tag, cases }: Choice): string =>
  `export type ${name} =\n${cases
    .map((one) => `  | { ${[`${tag}: ${one.tag};`, ...fieldsText(one.fields, '')].join(' ')} }`)
    .join('\n')};\n`;

/** Text with imports for everything it names that another module declares. */
function importing(text: string, modules: Readonly<Record<string, readonly string[]>>): string {
  const words = new Set(text.match(/\w+/g));
  const lines = Object.entries(modules).flatMap(([path, names]) => {
    const used = names.filter((name) => words.has(name));
    return used.length > 0 ? [`import { ${used.join(', ')} } from '${path}';`] : [];
  });
  return `${lines.join('\n')}\n\n${text}\n`;
}
