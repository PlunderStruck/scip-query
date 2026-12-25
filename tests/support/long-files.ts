import fc from 'fast-check';
import { realSources } from './mutations.js';

/**
 * Files whose size can be chosen. What grows is the number of things in them, each with a name of its own, as in
 * bundles, generated code and long lists of cases or exports.
 */
export interface LongFile {
  ending: string;
  /** The text with this many things in it. */
  text(count: number): string;
  /** Bytes for each of them, about. */
  each: number;
}

/** What the engine looks at more closely than at other code. */
const SNIPPETS = {
  '.js': [
    "const page = require('./pages/' + name);",
    'require(file); file = other; other = file;',
    'const found = /a+/.exec(text) && pattern.exec(found);',
    "spawn('node', [path.join(__dirname, 'jobs', name), file]);",
    "for (const one of fs.readdirSync(path.join(__dirname, 'jobs'))) require('./jobs/' + one);",
    "const all = import.meta.glob('./pages/*.js'), late = () => import(`./pages/${name}.js`);",
    "import('./late.js').then((module) => module.start(name));",
    "const path_ = './a' + '/b' + name + '/c' + text + '/d' + './e/f.js' + '/g/**';",
    "router.get('/members/:id/' + name, guard, (request) => text);",
    'list.push(name); list[0] = text; const list2 = []; list2.push(list2, list);',
    'this.name = name; this.text = this.name; exports.name = name; module.exports.text = text;',
    'Part.prototype.run = function () { return this.run(name); }; Part.next = Part;',
    "if (typeof name === 'string' && name && text || name === text || !text) { name.length; }",
    "switch (name) { case 'a': case 'b': text(); break; default: name(text); }",
    '/** @type {import("./kit.js").Part} */ let typed = name; typed.run(text);',
    'var name = name || {}; var text = text || name;',
  ],
  '.ts': [
    'class Part<T> extends Base<T> implements Runs<T> { held = this.make(); make(): T { return super.make(); } }',
    'interface Part { run(name: string): Part; run(name: number): this; readonly [key: string]: unknown }',
    "type Way = 'a' | 'b' | `c${Way}`; type Ways = { [K in Way]: Extract<Way, K> };",
    'const table = { run: (name: string) => table, text: { run: [1, 2, 3] as const } } satisfies object;',
    'enum Kind { A, B = A, C = B | A } const kind: Kind = Kind.A; kind === Kind.B;',
    'namespace Space { export const one = 1; export namespace Deep { export const two = one; } }',
    'function over(name: string): string; function over(name: number): number; function over(name: any) { return over(name); }',
    'const made = [1, 2, 3].map((one) => ({ one, two: one + 1 })).filter(({ two }) => two).reduce((a, b) => a + b.two, 0);',
    "@Controller('members') class Routes { @Get(':id') get(@Param('id') id: string) { return this.get(id); } }",
    'async function* each() { for await (const one of each()) yield* each(); }',
  ],
  '.tsx': [
    'const Page = ({ name }: { name: string }) => <Page name={name} onRun={() => name} {...rest}><b>{name}</b></Page>;',
    'function Row() { const [open, setOpen] = useState(false); return <><Row key={1} />{open && <Row />}</>; }',
  ],
} as const;

/** What stands before and after a list, and one entry of it with `#` for its number. */
const LISTS: ReadonlyArray<readonly [ending: string, before: string, entry: string, after: string]> = [
  ['.ts', 'const all = {\n', "key#: { at: #, name: 'n#' },\n", '};\nall.key0.at;\n'],
  ['.ts', 'const all = {\n', 'key#: () => all.key0(),\n', '};\nexport default all;\n'],
  ['.ts', 'const all = [\n', "{ at: #, name: 'n#' },\n", '];\nall[0].at;\n'],
  ['.ts', 'const all = [\n', '#,\n', '];\nall[0].at;\n'],
  ['.ts', 'export type All =\n', "| 'k#'\n", ";\nexport const one: All = 'k0';\n"],
  [
    '.ts',
    'export type All =\n',
    "| { kind: 'k#'; v: number; own#: string }\n",
    ";\nexport const read = (x: All) => x.kind === 'k1' ? x.own1 : x.v;\n",
  ],
  ['.ts', 'enum All {\n', 'K#,\n', '}\nAll.K0;\n'],
  ['.ts', 'enum All { Z,\n', 'K# = Z,\n', '}\nconst x: All = All.K0;\n'],
  ['.ts', 'class All {\n', 'm#() { return this.m0(); }\n', '}\nnew All().m0();\n'],
  ['.ts', 'class All {\n', 'f# = this.m(#);\n', 'm(a: number) { return a; } }\nnew All().f0;\n'],
  ['.ts', 'interface All {\n', 'm#(a: number): All;\n', '}\ndeclare const all: All; all.m0(1).m1(2);\n'],
  ['.js', 'var z = 1', ', a# = z', ';\na0;\n'],
  ['.js', 'var ', 'a#, ', 'z;\na0 = 1;\n'],
  ['.js', 'var z = 1;\n', 'var a# = z, b# = a#;\n', 'a0;\n'],
  ['.ts', 'function all(', 'a#: number, ', 'z: number) { return a0; }\n'],
  ['.js', 'all(', 'a#, ', 'z);\n'],
  ['.js', 'all(', '(x) => x#(x), ', 'z);\n'],
  ['.js', "const all = ''", " + a# + 'x'", ';\n'],
  ['.js', "const all = './a'", " + '/b#'", ';\n'],
  ['.js', 'const all = `', '${a#} x ', '`;\n'],
  ['.js', 'const all = start()', '\n.then((x) => f#(x))', ';\n'],
  [
    '.ts',
    'declare const start: { then(f: (x: number) => number): typeof start };\nconst all = start',
    '\n.then((x) => x + #)',
    ';\n',
  ],
  ['.js', 'if (x) {}', ' else if (x === #) { y(#); }\n', '\n'],
  [
    '.ts',
    "function all(x: string | number) { if (typeof x === 'string') { x.length; }",
    ' else if (x === #) { x.toFixed(#); }\n',
    '\n}\n',
  ],
  ['.js', 'switch (x) {\n', 'case #: y(#); break;\n', '}\n'],
  ['.js', 'switch (x) {\n', "case 'k#':\n", 'y(); }\n'],
  [
    '.ts',
    "type T = { k: 'a'; a: number } | { k: 'b'; b: string }; function all(x: T) {\n",
    "if (x.k === 'a') { x.a; } else { x.b; }\n",
    '}\n',
  ],
  ['.ts', 'function all(x?: { a?: { b: number } }) {\n', 'if (x && x.a && x.a.b === #) { x.a.b; }\n', '}\n'],
  ['.ts', 'function all(x?: { a?: { b: number } }) {\n', 'if (!x) return; x.a?.b;\n', '}\n'],
  ['.ts', 'function all(x: number | undefined) {\n', 'x = x! + #;\n', 'return x; }\n'],
  ['.js', 'function all(x) {\n', 'x = f#(x);\n', 'return x; }\n'],
  ['.js', 'const all = x', ' && x.a#', ';\n'],
  ['.js', 'const all = ', 'x === # ? f(#) : ', 'z;\n'],
  ['.js', 'export {\n', 'a#,\n', '};\nconst a0 = 1;\n'],
  ['.ts', '', 'export const a# = #;\n', ''],
  ['.ts', '', 'export function f#(a: number) { return f0(a); }\n', ''],
  ['.ts', '', 'export function f#(a: number) { return f#(a) + (a ? f0(a) : 1); }\n', ''],
  ['.ts', '', 'export class C# extends C0 { run() { return super.run(); } }\n', ''],
  ['.ts', '', 'export interface I# extends I0 { a#: I# }\n', ''],
  ['.ts', '', "export type T# = { a: T0; b: 'k#' };\n", ''],
  ['.ts', '', "import { a# } from './kit.js'; a#();\n", ''],
  ['.ts', '', "import a# from './p#.js'; a#();\n", ''],
  ['.ts', '', "export { a# } from './p#.js';\n", ''],
  ['.ts', '', "export * from './p#.js';\n", ''],
  ['.js', '', "const a# = require('./p#.js'); a#.b();\n", ''],
  ['.js', '', 'exports.a# = function () { return exports.a0(); };\n', ''],
  [
    '.js',
    'var __m = {\n',
    "'./p#.js': function (module, exports, require) { exports.a = require('./p0.js').a; },\n",
    '};\n',
  ],
  [
    '.js',
    'var __m = {\n',
    "#: [function (require, module, exports) { module.exports = require('./p0.js'); }, { './p0.js': 0 }],\n",
    '};\n',
  ],
  ['.js', 'var App = {};\n', 'App.n# = {}; App.n#.run = function () { return App.n0.run(); };\n', ''],
  ['.js', '', "App.define('A#', { extend: 'A0', run: function () { this.callParent(); } });\n", ''],
  ['.js', '(function () {\n', 'function f#(a) { return f0(a); }\n', '})();\n'],
  ['.tsx', 'const all = <>\n', '<b key="#">{a#}</b>\n', '</>;\n'],
  ['.tsx', 'const all = <Row\n', 'a#={() => run(#)}\n', '/>;\nfunction Row(props: any) { return props.a0; }\n'],
  ['.ts', 'declare module "x" {\n', 'export function f#(a: number): void;\n', '}\n'],
  ['.ts', '', 'declare module "x#" { export const a: number; }\n', ''],
  ['.ts', '', 'export namespace N# { export const a = N0.a; }\n', ''],
  ['.ts', '', "const p# = join(__dirname, 'a#', name#); load(p#);\n", ''],
  ['.js', '', "const p# = require(path.join(__dirname, 'a#', name#));\n", ''],
  ['.js', 'let file;\n', "file = 'p#'; require(file);\n", ''],
  ['.js', '', "app.get('/a/:id/b#', (q, r) => r.send(#));\n", ''],
  ['.ts', '', "@Get('/a#') class R# { @Post('b') run(@Body() b: R0) { return this.run(b); } }\n", ''],
  [
    '.ts',
    'type M = {\n',
    'a#: { x: number };\n',
    "};\ntype P = Partial<M>; type K = keyof M; declare const p: P; p.a0!.x; const k: K = 'a0';\n",
  ],
  [
    '.ts',
    'const fns = { \n',
    'a#: (x: number) => x,\n',
    '};\ntype F = { [K in keyof typeof fns]: ReturnType<(typeof fns)[K]> }; declare const f: F; f.a0;\n',
  ],
  ['.ts', 'type Tup = [', 'number, ', 'string];\ndeclare const t: Tup; const [a, b] = t; a; b;\n'],
  ['.ts', 'function pick(x: ', "'k#' | ", "'z') { return x; }\npick('k0');\n"],
  ['.js', '/**\n', ' * @param {number} a# some text about it\n', ' */\nfunction all(a0, a1) { return a0; }\n'],
  ['.js', '/*\n', ' * some text about it in "quotes" and src/a#.js\n', ' */\nfunction all(a0, a1) { return a0; }\n'],
  ['.js', '', '// TODO something #\n', 'function all(a0, a1) { return a0; }\n'],
  ['.js', 'x = "', 'a/b# ', '";\n'],
  ['.js', 'x = [\n', '"src/a#.js",\n', '];\n'],
  ['.js', 'label: for (;;) {\n', 'if (x) continue label; else break label;\n', '}\n'],
  ['.js', 'try {', ' x#(); } catch (e) { y(e); } try {', ' z(); } finally {}\n'],
];

const listed: fc.Arbitrary<LongFile> = fc.constantFrom(...LISTS).map(([ending, before, entry, after]) => ({
  ending,
  text: (count) =>
    before + Array.from({ length: count }, (_, at) => entry.replaceAll('#', String(at))).join('') + after,
  each: entry.length + 4,
}));

const modules = (ending: string, code: string): LongFile => ({
  ending,
  text: (count) =>
    Array.from({ length: count }, (_, at) => `function part${at}(name, text, file, list) {\n${code}\n}\n`).join(''),
  each: code.length + 50,
});
const special = fc
  .constantFrom<keyof typeof SNIPPETS>('.js', '.ts', '.tsx')
  .chain((ending) =>
    fc
      .uniqueArray(fc.constantFrom<string>(...SNIPPETS[ending]), { minLength: 1, maxLength: 3 })
      .map((lines) => modules(ending, lines.join('\n'))),
  );
const real = fc
  .constantFrom(...realSources.filter(({ ending, text }) => !ending.startsWith('.d') && text.length > 0))
  .map(({ ending, text }) => modules(ending, text));

export const longFiles = fc.oneof(listed, special, real);
