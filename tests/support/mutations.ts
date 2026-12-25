import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';

const ROOT = join(import.meta.dirname, '../..');

/** Real source to damage: this project's own, and a library's compiled JavaScript and declarations. */
export const realSources: ReadonlyArray<{ ending: string; text: string }> = [
  'src',
  'tests',
  'node_modules/fast-check/lib',
]
  .flatMap((folder) =>
    readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' }).map((path) => join(ROOT, folder, path)),
  )
  .filter((path) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path))
  .sort()
  .map((path) => ({ ending: /(?:\.d)?\.\w+$/.exec(path)![0], text: readFileSync(path, 'utf8') }))
  .filter(({ text }) => text.length < 40_000);

/** What a text can suddenly hold: anything that opens, closes, or changes how the rest is read. */
const PIECES =
  '{ } ( ) [ ] < > => = == ` ${ /* */ // \' " ... ?. ? : # @ ; , | & || ?? ** ! ~ \\ \\u{1F600} 1n 0x 1e .5 /a/g ' +
  '</div> <> </> /> <div> 😀 import export default type infer keyof typeof class extends implements enum namespace ' +
  'async await yield new function const let var declare abstract static get set readonly asserts satisfies as is in of ' +
  'for( while( do if( else case return throw try{ catch{ finally{ super. this. constructor( accessor using import( ' +
  'export=';
const INSERTS = [
  ...PIECES.split(' ').map((piece) => (/\w$/.test(piece) ? `${piece} ` : piece)),
  '\0',
  '\u2028',
  '\ufeff',
  '\r',
  '\t',
];

interface Mutation {
  how: 'delete' | 'repeat' | 'insert' | 'cut short' | 'mix' | 'rename';
  at: number;
  to: number;
  size: number;
  piece: string;
}

/** Source as it looks while somebody types, merges badly, or a disk fills up. */
export const damagedSources = fc
  .array(
    fc.record({
      source: fc.constantFrom(...realSources),
      other: fc.constantFrom(...realSources),
      mutations: fc.array(
        fc.record<Mutation>({
          how: fc.constantFrom('delete', 'repeat', 'insert', 'insert', 'cut short', 'mix', 'rename', 'rename'),
          at: fc.nat(),
          to: fc.nat(),
          size: fc.integer({ min: 1, max: 300 }),
          piece: fc.constantFrom(...INSERTS),
        }),
        { minLength: 1, maxLength: 6 },
      ),
    }),
    { minLength: 1, maxLength: 30, size: 'max' },
  )
  .map((files) =>
    Object.fromEntries(
      files.map(({ source, other, mutations }, at) => [
        `src/broken${at}${source.ending}`,
        mutations.reduce((text, mutation) => mutate(text, other.text, mutation), source.text),
      ]),
    ),
  );

function mutate(text: string, other: string, { how, at, to, size, piece }: Mutation): string {
  const place = at % (text.length + 1);
  const target = to % (text.length + 1);
  switch (how) {
    case 'delete':
      return text.slice(0, place) + text.slice(place + size);
    case 'repeat':
      return text.slice(0, target) + text.slice(place, place + size) + text.slice(target);
    case 'insert':
      return text.slice(0, place) + piece + text.slice(place);
    case 'cut short':
      return text.slice(0, place);
    case 'mix': {
      const from = to % (other.length + 1);
      return text.slice(0, place) + other.slice(from, from + size) + text.slice(place);
    }
    case 'rename': {
      // One name for another of the same file: this is how types come to depend on themselves.
      const [name, first] = nameAfter(text, place);
      const [replacement] = nameAfter(text, target);
      return name && replacement ? text.slice(0, first) + replacement + text.slice(first + name.length) : text;
    }
  }
}

function nameAfter(text: string, place: number): [name: string | undefined, at: number] {
  const names = /[A-Za-z_$][\w$]*/g;
  names.lastIndex = place;
  const found = names.exec(text);
  return [found?.[0], found?.index ?? 0];
}

const times = (piece: string) => (count: number) => piece.repeat(count);
const around = (open: string, inside: string, close: string) => (count: number) =>
  open.repeat(count) + inside + close.repeat(count);
const each = (write: (at: number) => string) => (count: number) =>
  Array.from({ length: count }, (_, at) => write(at)).join('');

/** Ways to nest or chain something any number of times. */
const DEEP: ReadonlyArray<(count: number) => string> = [
  (count) => `const x = ${around('(', '1', ')')(count)};`,
  (count) => `const x = ${times('(')(count)}`,
  (count) => `const x = ${around('[', '', ']')(count)};`,
  (count) => `const x = ${around('{ a: ', '1', '}')(count)};\nx.a.a.a;`,
  around('{', '', '}'),
  (count) => `const x = 1${times(' + 1')(count)};`,
  (count) => `const x = 1${times(' ** 1')(count)};`,
  (count) => `const x = (1${times(', 1')(count)});`,
  (count) => `let a; ${times('a = ')(count)}1;`,
  (count) => `function f(a?: string) { if (!a${times(' || !a')(count)}) return 1; return a.length; }`,
  (count) => `function f(a: string | null) { return a${each((at) => (at % 2 ? ' && a' : ' || a'))(count)}; }`,
  (count) => `const x = ${times('a ? 1 : ')(count)}2;`,
  (count) => `const x = ${times('!')(count)}1;`,
  (count) => `const x = ${times('new ')(count)}A;`,
  (count) => `const x = a${times('.b')(count)};`,
  (count) => `const x = a${times('()')(count)};`,
  (count) => `class Q { a() { return this; } }\nnew Q()${times('.a()')(count)};`,
  (count) => `const x = [1]${times('.map((one) => one)')(count)};`,
  (count) => `const same = <T>(x: T) => x;\nconst x = ${around('same(', '1', ')')(count)};`,
  (count) => `const x = ${times('() => ')(count)}1;`,
  (count) => `const x = ${around('(a: number) => (', '1', ')')(count)};`,
  around('function f() {', '', '}'),
  around('class A { m() { ', '', '} }'),
  (count) => `function f(x: number) { if (x) return;${each((at) => ` else if (x === ${at}) return ${at};`)(count)} }`,
  (count) =>
    `function f(x: string | number) { ${times('if (typeof x === "string") { x = 1; } else { x = "a"; }\n')(count)} x; }`,
  (count) => `const x = ${around('`${', '1', '}`')(count)};`,
  (count) => `const x = ${around('<a>', '', '</a>')(count)};`,
  (count) => `type X = ${around('Array<', 'string', '>')(count)};\ndeclare const x: X; x[0][0];`,
  (count) => `type X = string${times('[]')(count)};\ndeclare const x: X; x[0];`,
  (count) => `type X = ${around('{ a: ', '1', '}')(count)};\ndeclare const x: X; x.a.a;`,
  (count) => `type X<T> = ${times('T extends 1 ? 1 : ')(count)}2;\ndeclare const x: X<3>; x;`,
  (count) => `type X = 'a'${each((at) => `|'${at}'`)(count)};\ndeclare const x: X; x;`,
  (count) => `type X = { a: 1 }${each((at) => `&{ b${at}: 1 }`)(count)};\ndeclare const x: X; x.a;`,
  (count) => `const c0 = 1;\n${each((at) => `const c${at + 1} = c${at};\n`)(count)}`,
  (count) =>
    `type T0 = { a: 1 };\n${each((at) => `type T${at + 1} = T${at};\n`)(count)}declare const x: T${count}; x.a;`,
  (count) => `class C0 { a = 1 }\n${each((at) => `class C${at + 1} extends C${at} {}\n`)(count)}new C${count}().a;`,
  (count) => each((at) => `function f${at}() { return f${(at + 1) % count}(); }\n`)(count),
  (count) => `const ${around('{ a: ', 'x', '}')(count)} = y;`,
  (count) => `const x = ${times('a<')(count)}`,
  (count) => `const x = [${times('1, ')(count)}];`,
];

export const deepSources = fc
  .record({ write: fc.constantFrom(...DEEP), count: fc.oneof(fc.integer({ min: 1, max: 5_000 }), fc.constant(20_000)) })
  .map(({ write, count }) => ({ 'src/broken.tsx': write(count) }));
