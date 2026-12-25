import fc from 'fast-check';
import type { Files } from './project.js';

interface Around {
  type: (inner: string) => string;
  /** From a value of that type back to what is inside. */
  open: (value: string) => string;
}

const AROUND: readonly Around[] = [
  { type: (inner) => `Array<${inner}>`, open: (value) => `${value}[0]!` },
  { type: (inner) => `Map<string, ${inner}>`, open: (value) => `${value}.get('')!` },
  { type: (inner) => `Promise<${inner}>`, open: (value) => `(await ${value})` },
  { type: (inner) => `() => ${inner}`, open: (value) => `${value}()` },
  { type: (inner) => `Holder<${inner}>`, open: (value) => `${value}.held` },
  { type: (inner) => `Holder<${inner}>`, open: (value) => `${value}.give()` },
  { type: (inner) => `Holder<${inner}>`, open: (value) => `${value}.both[1]` },
  { type: (inner) => `Holder<${inner}>`, open: (value) => `${value}.change((one) => one).held` },
  { type: (inner) => `Named<string, ${inner}>`, open: (value) => `${value}.named.value` },
  { type: (inner) => `[Leaf, ${inner}]`, open: (value) => `${value}[1]` },
  { type: (inner) => inner, open: (value) => `same(${value})` },
  { type: (inner) => inner, open: (value) => `(await Promise.all([${value}]))[0]` },
];

/** Calls whose type parameter may be any of the registry, by what they take. */
const THROUGH = ['put', 'putAll', 'change', 'read'] as const;

/**
 * Programs whose types take the compiler thousands of steps to work out: keys of
 * a large tree joined to paths, a union made from a registry, an interface with
 * many fields minus one. They mostly stand between angle brackets, where nobody
 * may ever ask for them, and a value at the end of the way says whether they
 * came out right.
 */
export const costlyPrograms: fc.Arbitrary<{ files: Files }> = fc
  .record({
    /** Fields and depth of the tree, kinds in the registry, fields of the wide interface. */
    tree: fc.tuple(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 3 })),
    kinds: fc.integer({ min: 2, max: 240 }),
    fields: fc.integer({ min: 1, max: 260 }),
    /** Files that declare more of the wide interface, some as if it were built on itself. */
    more: fc.array(fc.boolean(), { maxLength: 7 }),
    uses: fc.array(
      fc.record({
        of: fc.constantFrom<Costly>('Paths', 'Known', 'Wide'),
        around: fc.array(fc.constantFrom(...AROUND), { maxLength: 3 }),
        at: fc.nat(1_000),
      }),
      { minLength: 1, maxLength: 12, size: 'max' },
    ),
    /** Values written out for calls that learn from them which kind is meant. */
    parts: fc.array(fc.record({ through: fc.constantFrom(...THROUGH), kind: fc.nat(1_000) }), { maxLength: 6 }),
  })
  .map(({ tree, kinds, fields, more, uses, parts }) => ({
    files: {
      'src/types.ts': typesText(tree, kinds, fields),
      ...Object.fromEntries(
        more.map((looped, at) => [
          `src/more${at}.ts`,
          `import type { Leaf } from './types';\ndeclare module './types' {\n  interface Fields${looped ? ' extends Fields' : ''} {\n    more${at}: Leaf;\n  }\n}\n`,
        ]),
      ),
      'src/use.ts': usesText(uses, parts, { kinds, fields, tree, more: more.length }),
    },
  }));

type Costly = 'Paths' | 'Known' | 'Wide';
type Through = (typeof THROUGH)[number];
interface Use {
  of: Costly;
  around: readonly Around[];
  at: number;
}
function typesText([breadth, depth]: readonly [number, number], kinds: number, fields: number): string {
  const count = (total: number): number[] => Array.from({ length: total }, (_, at) => at);
  const tree = (left: number): string =>
    `{ ${count(breadth)
      .map((at) => `k${at}: ${left === 1 ? 'string' : tree(left - 1)}`)
      .join('; ')} }`;
  return `export interface Leaf {
  leaf: number;
}
type Tree = ${tree(depth)};
type Joined<T, Start extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? \`\${Start}\${K}\` : Joined<T[K], \`\${Start}\${K}.\`>;
}[keyof T & string];
/** Each way through the tree, as \`k0.k1.k2\`. */
export type Paths = Joined<Tree>;
export interface Registry {
${count(kinds)
  .map((at) => `  kind${at}: { own${at}: Leaf; shared: Leaf };`)
  .join('\n')}
}
type Entry<K extends keyof Registry> = { kind: K; props: Registry[K]; all: Leaf };
/** One of the registry, told apart by \`kind\`. */
export type Known = Extract<
  Exclude<{ [K in keyof Registry]: Entry<K> }[keyof Registry], { kind: 'none' }>,
  { props: { shared: { leaf: number } }; all: { leaf: number } }
>;
type OneOf<T extends Known> = T extends T
  ? { kind: T['kind']; props?: Partial<T['props']> } & Partial<Omit<T, 'kind' | 'props'>>
  : never;
type Id<T extends Known> = string & { of?: T };
export declare function put<T extends Known>(part: OneOf<T>): Id<T>;
export declare function putAll<T extends Known>(parts: readonly OneOf<T>[]): Leaf;
export declare function change<T extends Known = Known>(part: OneOf<T> | null | undefined): Leaf;
export declare function change<T extends Known = Known>(id: Id<T>, part: OneOf<T>): T;
export declare function read<T extends Known = Known>(id: Id<T> | T): T;
export interface Fields {
${count(fields)
  .map((at) => `  field${at}: Leaf;`)
  .join('\n')}
}
interface Asked {
${count(fields)
  .map((at) => `  field${at}: { leaf: number };`)
  .join('\n')}
}
/** Only there once every field was compared. */
type Checked = Extract<Fields, Asked>;
export type Wide = Omit<Checked, 'field0'> & { own: Leaf };
export interface Holder<T> {
  held: T;
  both: [Leaf, T];
  give(): T;
  change<U>(change: (value: T) => U): Holder<U>;
}
export interface Named<K extends string, V> {
  named: { key: K; value: V };
}
/** What nobody says is one of the costly types. */
export interface Usual<A = Known, B extends object = Wide, C extends string = Paths> {
  known: A;
  wide: B;
  table: Record<C, Leaf>;
  only: Leaf;
}
export declare function given<T>(): T;
export declare function usual<A = Known, B = Wide>(): Usual<A, B & object>;
export const same = <T>(value: T): T => value;
`;
}

interface Sizes {
  tree: readonly [number, number];
  kinds: number;
  fields: number;
  more: number;
}

function partText(through: Through, kind: number, index: number): string {
  const part = `{ kind: 'kind${kind}', all: { leaf: ${index} }, props: { own${kind}: { leaf: ${index} } } }`;
  switch (through) {
    case 'put':
      return `  void put(${part}).length;`;
    case 'putAll':
      return `  void putAll([${part}, ${part}]).leaf;`;
    case 'change':
      return `  void [change(${part}).leaf, change('', ${part}).all.leaf];`;
    case 'read':
      return `  void [read('').all.leaf, read<Extract<Known, { kind: 'kind${kind}' }>>('').props.own${kind}.leaf];`;
  }
}

function usesText(uses: readonly Use[], parts: readonly { through: Through; kind: number }[], sizes: Sizes): string {
  const lines = uses.map(({ of, around, at }, index) => {
    const type = around.reduce((inner, one) => one.type(inner.includes('=>') ? `(${inner})` : inner), of as string);
    const name = `value${index}`;
    const open = (value: string): string => around.reduceRight((inner, one) => one.open(inner), value);
    const plain = around.length === 0 && at % 3 === 0;
    const short = plain ? { Paths: 'usual().table', Known: 'usual().known', Wide: 'usual().wide' }[of] : null;
    return [
      `  const ${name} = ${short ?? `given<${type}>()`};`,
      `  const inner${index} = ${short ? name : open(name)};`,
      ...readings(of, `inner${index}`, at, sizes, short !== null),
    ].join('\n');
  });
  return `import { change, given, put, putAll, read, same, usual, type Holder, type Known, type Leaf, type Named, type Paths, type Wide } from './types';

export async function use() {
${[...lines, ...parts.map(({ through, kind }, index) => partText(through, kind % sizes.kinds, index))].join('\n')}
  void [change, put, putAll, read, same, usual, given<Holder<Leaf>>(), given<Known>(), given<Named<'', Leaf>>(), given<Paths>(), given<Wide>()];
  return usual().only.leaf;
}
`;
}

function readings(of: Costly, value: string, at: number, sizes: Sizes, isTable: boolean): string[] {
  if (of === 'Paths') {
    const path = Array.from({ length: sizes.tree[1] }, (_, step) => `k${(at + step) % sizes.tree[0]}`).join('.');
    if (isTable) return [`  void ${value}['${path}'].leaf;`];
    return [`  const table${at}${value} = given<Record<Paths, Leaf>>();`, `  void table${at}${value}[${value}].leaf;`];
  }
  if (of === 'Known') {
    const kind = at % sizes.kinds;
    return [
      `  void [${value}.all.leaf, ${value}.props.shared.leaf];`,
      `  if (${value}.kind === 'kind${kind}') void ${value}.props.own${kind}.leaf;`,
    ];
  }
  const field = at % sizes.fields;
  const more = sizes.more > 0 ? [`  void ${value}.more${at % sizes.more}.leaf;`] : [];
  return [`  void [${value}.own.leaf${field > 0 ? `, ${value}.field${field}.leaf` : ''}];`, ...more];
}
