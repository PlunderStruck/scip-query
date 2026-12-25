import fc from 'fast-check';
import type { Files } from './project.js';

/** Where a literal comes from. Some may become a wider type, others say what they are for good. */
export const FROM = [
  `'a'`,
  'kind',
  'only',
  'NAME',
  'loose',
  'thing.kind',
  'thing.fixed',
  'made.own',
  `('b' as const)`,
] as const;

/** What can happen to it on its way. */
export const THROUGH: readonly ((value: string) => string)[] = [
  (value) => `same(${value})`,
  (value) => `same<Kind | string>(${value})`,
  (value) => `held(${value}).it`,
  (value) => `held({ key: ${value} }).it.key`,
  (value) => `held([${value}]).it[0]!`,
  (value) => `kept(${value}).it`,
  (value) => `keptIn({ key: ${value} }).it`,
  (value) => `either(${value}, ${value})`,
  (value) => `two(${value}, 'b').it`,
  (value) => `[${value}][0]!`,
  (value) => `[${value}].map((one) => one)[0]!`,
  (value) => `[${value}].map((one) => ({ key: one }))[0]!.key`,
  (value) => `({ key: ${value} }).key`,
  (value) => `({ key: ${value} } as const).key`,
  (value) => `(flag ? ${value} : 'c')`,
  (value) => `(flag ? ${value} : null)!`,
  (value) => `(maybe ?? ${value})`,
  (value) => `(${value} satisfies string)`,
  (value) => `new Held(${value}).it`,
  (value) => `(() => ${value})()`,
  (value) => `((one = ${value}) => one)()`,
  (value) => `run(() => ${value})`,
  (value) => `run(() => { if (flag) return ${value}; return 'b'; })`,
  (value) => `passed(${value}, (one) => one)`,
];

/** Where it ends up. */
export const PLACES: readonly ((name: string, value: string) => string)[] = [
  (name, value) => `  let ${name} = ${value};`,
  (name, value) => `  const ${name} = ${value};`,
  (name, value) => `  const { ${name} } = { ${name}: ${value} };`,
  (name, value) => `  const [${name}] = [${value}];`,
  (name, value) => `  function get${name}() { return ${value}; }\n  const ${name} = get${name}();`,
  (name, value) => `  class In${name} { field = ${value}; }\n  const ${name} = new In${name}().field;`,
  (name, value) => `  class In${name} { readonly field = ${value}; }\n  let ${name} = new In${name}().field;`,
  (name, value) => `  let ${name};\n  ${name} = ${value};`,
];

/**
 * Programs that pass literals around. Whether `'a'` is still `'a'` at the end or
 * has become `string` decides which interface the last line reads from.
 */
export const literalPrograms: fc.Arbitrary<{ files: Files }> = fc
  .array(
    fc.record({
      from: fc.constantFrom(...FROM),
      through: fc.array(fc.constantFrom(...THROUGH), { maxLength: 2 }),
      place: fc.constantFrom(...PLACES),
    }),
    { minLength: 1, maxLength: 12, size: 'max' },
  )
  .map((uses) => ({ files: literalFiles(uses) }))
  // In `const [name] = [maybe ?? run(() => 'a')]` the compiler goes by the pattern, which asks for nothing.
  .filter(({ files }) => !/maybe \?\? run/.test(files['src/use.ts'] ?? ''));

export interface LiteralUse {
  from: string;
  through: readonly ((value: string) => string)[];
  place: (name: string, value: string) => string;
}
export function literalFiles(uses: readonly LiteralUse[]): Files {
  const text = uses.map(({ from, through, place }, index) => {
    const value = through.reduce((inner, step) => step(inner), from);
    return `${place(`value${index}`, value)}\n  void given<Of<typeof value${index}>>().it.leaf;`;
  });
  return {
    'src/kinds.ts': KINDS,
    'src/use.ts': `import { type Kind, type Of, either, flag, given, Held, held, kept, keptIn, kind, made, maybe, NAME, only, passed, run, same, thing, two } from './kinds';

export function use(loose = kind) {
${text.join('\n')}
  void [either, flag, given<Kind>(), Held, held, kept, keptIn, made, maybe, NAME, only, passed, run, same, thing, two];
}
`,
  };
}

const KINDS = `export interface Leaf {
  leaf: number;
}
export type Kind = 'a' | 'b' | 'c';
interface OfText {
  it: Leaf;
}
interface OfA {
  it: Leaf;
}
interface OfB {
  it: Leaf;
}
interface OfC {
  it: Leaf;
}
interface OfOther {
  it: Leaf;
}
export type Of<T> = string extends T ? OfText : T extends 'a' ? OfA : T extends 'b' ? OfB : T extends 'c' ? OfC : OfOther;
export interface Box<T> {
  it: T;
}
export const NAME = 'b';
export declare const kind: Kind;
export declare const only: 'c';
export declare const flag: boolean;
export declare const maybe: Kind | undefined;
export declare const thing: { kind: 'a' | 'b'; readonly fixed: 'a' };
export const made = { own: 'a' };
export declare function given<T>(): T;
export declare function same<T>(value: T): T;
export declare function held<T>(value: T): Box<T>;
export declare class Held<T> {
  constructor(it: T);
  it: T;
}
export declare function kept<K extends string>(value: K): Box<K>;
export declare function keptIn<K extends string>(value: { key: K }): Box<K>;
export declare function either<T>(a: T, b: T): T;
export declare function two<T>(a: T, b: T): Box<T>;
export declare function run<T>(make: () => T): T;
export declare function passed<T, U>(value: T, change: (value: T) => U): U;
`;
