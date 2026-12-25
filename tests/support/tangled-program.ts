import fc from 'fast-check';
import type { Files } from './project.js';

/** Files whose code needs each other in every way there is, straight or through files that pass everything on. */

const KINDS = ['function', 'overloaded', 'later', 'now', 'pair', 'class', 'state', 'enum', 'type'] as const;
type Kind = (typeof KINDS)[number];

interface Use {
  /** The number of an item. */
  item: number;
  how: number;
}

interface Item {
  file: number;
  kind: Kind;
  isExported: boolean;
  uses: Use[];
}

const usesArb = fc.array(fc.record({ item: fc.nat(99), how: fc.nat(99) }), { maxLength: 3 });

/** How a file imports from another one. `barrel` goes through `index.ts`, and `far` through a file that passes that on. */
const WAYS = ['names', 'names', 'names', 'space', 'barrel', 'far', 'barrel space', 'later'] as const;

const shapeArb = fc.record({
  files: fc.integer({ min: 2, max: 5 }),
  items: fc.array(
    fc.record({
      file: fc.nat(99),
      kind: fc.constantFrom(...KINDS),
      isExported: fc.integer({ max: 5, min: 0 }).map((chance) => chance > 0),
      uses: usesArb,
    }),
    { minLength: 2, maxLength: 12 },
  ),
  ways: fc.array(fc.constantFrom(...WAYS), { minLength: 30, maxLength: 30 }),
  /** Code that runs when a file loads. */
  loading: fc.array(fc.record({ file: fc.nat(99), uses: usesArb }), { maxLength: 2 }),
  effects: fc.array(fc.record({ from: fc.nat(99), to: fc.nat(99) }), { maxLength: 2 }),
  /** One statement for all names of a path. */
  isGathered: fc.boolean(),
  /** Files that also pass on what another one has. */
  passes: fc.array(fc.record({ from: fc.nat(99), item: fc.nat(99) }), { maxLength: 2 }),
});
type Shape = typeof shapeArb extends fc.Arbitrary<infer T> ? T : never;

/** What an item is called where it is declared. */
const NAMES: Record<Kind, (at: number) => string> = {
  function: (at) => `go${at}`,
  overloaded: (at) => `pick${at}`,
  later: (at) => `later${at}`,
  now: (at) => `now${at}`,
  pair: (at) => `left${at}`,
  class: (at) => `Thing${at}`,
  state: (at) => `state${at}`,
  enum: (at) => `Level${at}`,
  type: (at) => `Shape${at}`,
};

/** Ways to use something by its name. */
const USES: Record<Kind, readonly ((name: string) => string)[]> = {
  function: [(name) => `${name}()`, (name) => name, (name) => `...${name}()`],
  overloaded: [(name) => `${name}('a')`],
  later: [(name) => `${name}()`],
  now: [(name) => name, (name) => `{ now: ${name} }`, (name) => `{ ...${name} }`],
  pair: [(name) => name, (name) => name.replace('left', 'right')],
  class: [
    (name) => `new ${name}()`,
    (name) => `${name}.make()`,
    (name) => `${name}.KIND`,
    (name) => `${name}.other`,
    (name) => name,
  ],
  state: [(name) => name, (name) => `${name.replace('state', 'set')}()`],
  enum: [(name) => `${name}.High`],
  type: [(name) => `null as ${name} | null`],
};
const asType = (name: string): string => `undefined as typeof ${name} | undefined`;

/** How to write what is declared, given one line for each thing it uses. */
const list = (uses: readonly string[]): string => `[\n${uses.map((use) => `    ${use},\n`).join('')}  ]`;
const DECLARED: Record<Kind, (name: string, at: number, uses: readonly string[], out: string) => string> = {
  function: (name, _, uses, out) => `${out}function ${name}(): unknown {\n  return ${list(uses)};\n}`,
  overloaded: (name, _, uses, out) =>
    `${out}function ${name}(a: string): unknown;\n${out}function ${name}(a: number): unknown;\n` +
    `${out}function ${name}(a: unknown): unknown {\n  return [a, ${list(uses)}];\n}`,
  later: (name, _, uses, out) => `${out}const ${name} = (): unknown => ${list(uses)};`,
  now: (name, _, uses, out) => `${out}const ${name}: unknown = ${list(uses)};`,
  pair: (name, at, uses, out) =>
    `${out}const { ${name}, right${at} }: Record<string, unknown> = {\n  ${name}: ${list(uses)},\n};`,
  class: (name, _, uses, out) =>
    `${out}class ${name} {\n  static KIND = 'a';\n  static readonly other: unknown = ${list(uses.slice(2))};\n` +
    `  static make(): unknown {\n    return ${list(uses.slice(0, 1))};\n  }\n` +
    `  run(): unknown {\n    return ${list(uses.slice(1, 2))};\n  }\n}`,
  state: (name, at, uses, out) =>
    `${out}let ${name}: unknown = null;\n${out}function set${at}(): void {\n  ${name} = ${list(uses)};\n}`,
  enum: (name, _, __, out) => `${out}enum ${name} {\n  Low,\n  High,\n}`,
  type: (name, _, __, out) => `${out}interface ${name} {\n  a: string;\n}`,
};

const fileName = (file: number): string => `file${file}`;

class Writer {
  readonly #items: Item[];

  constructor(private readonly shape: Shape) {
    const { files, items } = shape;
    this.#items = items.map((item) => ({ ...item, file: item.file % files }));
  }

  files(): Files {
    const own = Array.from({ length: this.shape.files }, (_, file) => file);
    const everything = own.map((file) => `export * from './${fileName(file)}.js';\n`).join('');
    return {
      ...Object.fromEntries(own.map((file) => [`src/${fileName(file)}.ts`, this.#write(file)])),
      'src/index.ts': everything,
      'src/all.ts': "export * from './index.js';\n",
    };
  }

  /** The items that a file passes on from others. */
  #passed(file: number): number[] {
    const { files, passes } = this.shape;
    const all = passes.filter(({ from }) => from % files === file).map(({ item }) => item % this.#items.length);
    const isPassed = (at: number): boolean => {
      const { kind, file: home, isExported } = this.#items[at]!;
      return home !== file && isExported && kind !== 'type';
    };
    return [...new Set(all)].filter(isPassed);
  }

  #write(file: number): string {
    const { files, loading, effects, isGathered } = this.shape;
    const imports = new Imports();
    const used = (uses: readonly Use[]): string[] => uses.flatMap((use) => this.#use(file, use, imports));
    const code = this.#items.flatMap(({ kind, uses, isExported, file: home }, at) =>
      home === file ? [DECLARED[kind](NAMES[kind](at), at, used(uses), isExported ? 'export ' : '')] : [],
    );
    const running = loading.filter((one) => one.file % files === file).map(({ uses }) => `void ${list(used(uses))};`);
    const before = effects.filter(({ from, to }) => from % files === file && to % files !== file);
    const onward = this.#passed(file).map((at) => {
      const { kind, file: home } = this.#items[at]!;
      return `export { ${NAMES[kind](at)} as passed${at} } from './${fileName(home)}.js';`;
    });
    return [
      ...before.map(({ to }) => `import './${fileName(to % files)}.js';`),
      ...imports.statements(isGathered),
      ...onward,
      ...code,
      ...running,
      'export {};',
      '',
    ].join('\n');
  }

  /** A use of an item in a file, which imports it for that. */
  #use(file: number, { item, how }: Use, imports: Imports): string[] {
    const at = item % this.#items.length;
    const { kind, file: home, isExported } = this.#items[at]!;
    const ways = USES[kind];
    const write = how % 7 === 0 && kind !== 'type' ? asType : ways[how % ways.length]!;
    const name = NAMES[kind](at);
    if (home === file) return [write(name)];
    if (!isExported) return [];
    const text = write(name);
    // `right3` and `set3` stand beside what gives the item its name.
    const wanted = /\b(?:right|set)\d+/.exec(text)?.[0] ?? name;
    const passing = this.#passing(at).find((one) => one !== file);
    if (passing !== undefined && wanted === name && how % 5 === 0) {
      imports.name(`./${fileName(passing)}.js`, `passed${at}`);
      return [text.replace(name, `passed${at}`)];
    }
    const way = this.shape.ways[(file * this.shape.files + home) % this.shape.ways.length]!;
    const path = `./${way === 'far' ? 'all' : way.startsWith('barrel') ? 'index' : fileName(home)}.js`;
    if (way === 'later' && kind !== 'type' && write !== asType)
      return [`import('${path}').then((late) => late.${wanted})`];
    if (!way.endsWith('space')) {
      imports.name(path, wanted);
      return [text];
    }
    const space = way === 'space' ? `file${home}` : 'everything';
    imports.space(path, space);
    if (how % 9 === 0 && kind !== 'type') return [`{ whole: ${space} }`];
    return [text.replace(wanted, `${space}.${wanted}`)];
  }

  #passing(item: number): number[] {
    return [...Array(this.shape.files).keys()].filter((file) => this.#passed(file).includes(item));
  }
}

/** What a file imports, by the paths. */
class Imports {
  readonly #names = new Map<string, Set<string>>();
  readonly #spaces = new Set<string>();

  name(path: string, name: string): void {
    this.#names.set(path, (this.#names.get(path) ?? new Set()).add(name));
  }

  space(path: string, name: string): void {
    this.#spaces.add(`import * as ${name} from '${path}';`);
  }

  statements(isGathered: boolean): string[] {
    const named = [...this.#names].flatMap(([path, names]) =>
      (isGathered ? [[...names].join(', ')] : [...names]).map((own) => `import { ${own} } from '${path}';`),
    );
    return [...this.#spaces, ...named].sort();
  }
}

export const tangledPrograms: fc.Arbitrary<Files> = shapeArb.map((shape) => new Writer(shape).files());
