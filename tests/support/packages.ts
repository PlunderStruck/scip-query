import fc from 'fast-check';
import type { Files } from './project.js';

/**
 * Random projects that use installed packages, laid out the ways npm, pnpm and workspaces do it.
 * What a package makes of `Red` tells which of its files was read: the right one gives a `Red` back,
 * and every other one, there to be picked by mistake, gives a `Blue`.
 */
export interface Installed {
  files: Files;
  /** Links to make, by where they are, to a path from the project's root. */
  links: Readonly<Record<string, string>>;
}

const RIGHT = 'T';
const WRONG = 'T extends { mate: infer M } ? M : T';

type Style = 'names' | 'default' | 'object' | 'namespace';

/** Declarations that hand a value on. */
function declarations(style: Style, gives: string): string {
  const held = `export interface Held<T> {\n  held: ${gives};\n}\n`;
  if (style === 'names') return `${held}export declare function wrap<T>(value: T): Held<T>;\n`;
  if (style === 'default') return `${held}export default function wrap<T>(value: T): Held<T>;\n`;
  const deep = `  namespace deep {\n    interface Inner<T> {\n      inner: ${gives};\n    }\n  }\n`;
  const inside = `  interface Held<T> {\n    held: ${gives};\n    deep: deep.Inner<T>;\n  }\n  function wrap<T>(value: T): Held<T>;\n${deep}`;
  if (style === 'namespace') return `declare namespace api {\n${inside}}\nexport = api;\n`;
  return `declare function wrap<T>(value: T): wrap.Held<T>;\ndeclare namespace wrap {\n  interface Held<T> {\n    held: ${gives};\n  }\n}\nexport = wrap;\n`;
}

/** How a package says where its types are. The paths in `right` count, those in `wrong` do not. */
interface Layout {
  manifest: Record<string, unknown>;
  right: readonly string[];
  wrong: readonly string[];
  /** Import paths below the package's name, and the file that each leads to. */
  below?: Readonly<Record<string, string>>;
  /** What `require` finds instead of the first of `right`. */
  required?: string;
}

const PLAIN: readonly Layout[] = [
  { manifest: { types: './lib/main.d.ts', main: './index.js' }, right: ['lib/main.d.ts'], wrong: ['index.d.ts'] },
  { manifest: { typings: 'lib/main.d.ts' }, right: ['lib/main.d.ts'], wrong: ['index.d.ts'] },
  { manifest: { types: 'lib/main' }, right: ['lib/main.d.ts'], wrong: ['index.d.ts'] },
  { manifest: { main: './lib/main.js' }, right: ['lib/main.d.ts'], wrong: ['index.d.ts'] },
  { manifest: { main: 'lib' }, right: ['lib/index.d.ts'], wrong: ['index.d.ts'] },
  { manifest: {}, right: ['index.d.ts'], wrong: ['main.d.ts'] },
  {
    manifest: { types: './index.d.ts' },
    right: ['index.d.ts', 'sub.d.ts', 'deep/index.d.ts'],
    wrong: ['sub/index.d.ts', 'deep/deep.d.ts'],
    below: { '/sub': 'sub.d.ts', '/deep': 'deep/index.d.ts', '/sub.js': 'sub.d.ts' },
  },
  {
    manifest: { types: './old/index.d.ts', typesVersions: { '>=4.0': { '*': ['new/*'] }, '*': { '*': ['old/*'] } } },
    right: ['new/old/index.d.ts', 'new/sub.d.ts'],
    wrong: ['old/index.d.ts', 'sub.d.ts', 'old/sub.d.ts'],
    below: { '/sub': 'new/sub.d.ts' },
  },
];

const MAPPED: readonly Layout[] = [
  { manifest: { exports: './lib/main.js' }, right: ['lib/main.d.ts'], wrong: ['index.d.ts'] },
  {
    manifest: { types: './old.d.ts', exports: { '.': { types: './new.d.ts', default: './new.js' } } },
    right: ['new.d.ts'],
    wrong: ['old.d.ts', 'index.d.ts'],
  },
  {
    manifest: { exports: { types: './new.d.ts', default: './old.js' } },
    right: ['new.d.ts'],
    wrong: ['old.d.ts', 'index.d.ts'],
  },
  {
    manifest: { exports: { '.': { import: './main.mjs', require: './main.cjs' } } },
    right: ['main.d.mts'],
    wrong: ['index.d.ts'],
    required: 'main.d.cts',
  },
  {
    manifest: {
      exports: {
        '.': {
          require: { types: './cjs/main.d.cts', default: './cjs/main.cjs' },
          import: { types: './esm/main.d.mts', default: './esm/main.mjs' },
        },
      },
    },
    right: ['esm/main.d.mts'],
    wrong: ['index.d.ts'],
    required: 'cjs/main.d.cts',
  },
  {
    manifest: {
      exports: {
        '.': './index.js',
        './sub': { browser: './browser/sub.js', default: './lib/sub.js' },
        './parts/*': './lib/*.js',
        './parts/deep/*': { types: './deep/*.d.ts', default: './deep/*.js' },
        './parts/hidden/*': null,
        './exact.js': './lib/exact.js',
      },
    },
    right: ['index.d.ts', 'lib/sub.d.ts', 'lib/one.d.ts', 'deep/two.d.ts', 'lib/exact.d.ts'],
    wrong: ['sub.d.ts', 'browser/sub.d.ts', 'lib/deep/two.d.ts', 'lib/hidden/three.d.ts', 'exact.d.ts'],
    below: {
      '/sub': 'lib/sub.d.ts',
      '/parts/one': 'lib/one.d.ts',
      '/parts/deep/two': 'deep/two.d.ts',
      '/exact.js': 'lib/exact.d.ts',
      '/parts/hidden/three': '',
      '/lib/sub': '',
    },
  },
];

/**
 * Paths the project itself gives a name, and the file of `src` that each leads to. Under `imports` they
 * start with `#`, under `exports` with the project's own name.
 */
const NAMED: Readonly<Record<string, unknown>> = {
  '/one': './src/own/one.js',
  '/parts/*': { types: './src/own/*.ts', default: './built/*.js' },
  '/parts/deep/*': { special: './src/own/special/*.js', default: './src/own/deep/*.js' },
  '/parts/hidden': null,
  '/built/*': './out/own/*.js',
  '/either': { require: './src/own/common.cjs', import: './src/own/modern.mjs' },
};
const OWN_FILES: Readonly<Record<string, boolean>> = {
  'one.ts': true,
  'two.ts': true,
  'deep/three.ts': true,
  'special/three.ts': false,
  'hidden.ts': false,
  'deep.ts': true,
  'common.cts': true,
  'modern.mts': true,
  'four.ts': true,
};
const OWN_PATHS = [
  '/one',
  '/parts/two',
  '/parts/deep/three',
  '/parts/hidden',
  '/built/four',
  '/built/deep/three',
  '/either',
];

/** How a file of the project names what it uses. */
const uses = ['named', 'whole', 'default', 'type', 'later', 'required'] as const;

const layouts = fc.oneof(fc.constantFrom(...PLAIN), fc.constantFrom(...MAPPED));

const packages = fc.record({
  scoped: fc.boolean(),
  layout: layouts,
  style: fc.constantFrom<Style>('names', 'names', 'default', 'object', 'namespace'),
  place: fc.constantFrom('hoisted', 'hoisted', 'linked', 'workspace', 'types', 'above'),
  /** Give on what an earlier package has, from the copy it brings along or from the shared one. */
  passes: fc.option(fc.record({ which: fc.nat(3), own: fc.boolean(), how: fc.constantFrom('names', 'all', 'type') }), {
    freq: 3,
  }),
});

const readers = fc.record({
  which: fc.nat(3),
  below: fc.nat(5),
  how: fc.constantFrom(...uses),
  ending: fc.constantFrom('.ts', '.ts', '.ts', '.tsx', '.mts', '.cts'),
  folder: fc.constantFrom('src', 'src/inner'),
  spelling: fc.option(fc.record({ at: fc.nat(), how: fc.nat(4) }), { freq: 2 }),
  /** The project adds something of its own to the package. */
  adds: fc.boolean(),
  /** Read one of the project's own files by the name it has in `package.json` instead. */
  own: fc.option(fc.record({ path: fc.constantFrom(...OWN_PATHS), by: fc.constantFrom('#own', 'example') }), {
    freq: 4,
  }),
});

export const resolutions = [
  { module: 'esnext', moduleResolution: 'bundler' },
  { module: 'preserve' },
  { module: 'nodenext' },
  { module: 'node16', moduleResolution: 'node16' },
  { module: 'commonjs', moduleResolution: 'node', ignoreDeprecations: '5.0' },
  { module: 'commonjs' },
] as const;

export const installedPackages: fc.Arbitrary<Installed> = fc
  .record({
    options: fc.constantFrom(...resolutions),
    special: fc.boolean(),
    esm: fc.boolean(),
    all: fc.array(packages, { minLength: 1, maxLength: 4 }),
    readers: fc.array(readers, { minLength: 1, maxLength: 6 }),
  })
  .map(install)
  .map((installed) => Object.assign(installed, { [fc.toStringMethod]: () => shown(installed) }));

type Package = typeof packages extends fc.Arbitrary<infer P> ? P : never;
type Reader = typeof readers extends fc.Arbitrary<infer R> ? R : never;

interface Plan {
  options: (typeof resolutions)[number];
  /** The project looks at a condition of its own. */
  special: boolean;
  esm: boolean;
  all: Package[];
  readers: Reader[];
}

/** What a file of the project adds to a package, and code that needs it beside what was there. */
function additions(path: string, style: Style, at: number): string {
  const nested = style === 'namespace';
  const deep = `  namespace deep {\n    interface Inner<T> {\n      more${at}: T;\n    }\n    interface New${at}<T> {\n      fresh: T;\n    }\n  }\n`;
  const block = `declare module '${path}' {\n  interface Held<T> {\n    added${at}: T;\n  }\n${nested ? deep : ''}}\n`;
  const reading = `export const more = (one: import('${path}').Held<Red>) => [one.added${at}.mate.id, one.held.id];\n`;
  if (!nested) return block + reading;
  return `${block}${reading}export const deeper = (one: import('${path}').Held<Red>) => [one.deep.inner.id, one.deep.more${at}.id];\nexport const fresh = (one: import('${path}').deep.New${at}<Red>) => one.fresh.id;\n`;
}

const nameOf = ({ scoped }: Package, at: number): string => (scoped ? `@team/pack${at}` : `pack${at}`);

function install({ options, special, esm, all, readers }: Plan): Installed {
  const named = (start: string): Record<string, unknown> =>
    Object.fromEntries(Object.entries(NAMED).map(([path, target]) => [`${start}${path}`, target]));
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: 'example',
      ...(esm ? { type: 'module' } : {}),
      exports: named('.'),
      imports: named('#own'),
    }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'es2022',
        esModuleInterop: true,
        moduleDetection: 'force',
        jsx: 'preserve',
        strict: true,
        noEmit: true,
        types: [],
        rootDir: 'src',
        outDir: 'out',
        ...options,
        // Older ways to find packages know no conditions.
        ...(special && !['node', undefined].includes((options as { moduleResolution?: string }).moduleResolution)
          ? { customConditions: ['special'] }
          : {}),
      },
      include: ['src'],
    }),
    'src/shapes.d.ts':
      'export interface Red {\n  id: number;\n  mate: Blue;\n}\nexport interface Blue {\n  id: string;\n  mate: Red;\n}\n',
  };
  for (const [path, right] of Object.entries(OWN_FILES)) {
    const gives = right || (special && path.startsWith('special/')) ? RIGHT : WRONG;
    files[`src/own/${path}`] =
      `export interface Held<T> {\n  held: ${gives};\n}\nexport declare function wrap<T>(value: T): Held<T>;\n`;
  }
  const links: Record<string, string> = {};
  // The compiler takes two copies of one version for the same, whatever is in them.
  let copies = 0;
  const put = (folder: string, name: string, one: Package, gives: string, extra = ''): void => {
    const { manifest, right, wrong, required } = one.layout;
    files[`${folder}/package.json`] = JSON.stringify({ name, version: `${(copies += 1)}.0.0`, ...manifest });
    const other = gives === RIGHT ? WRONG : RIGHT;
    right.forEach(
      (path, at) => (files[`${folder}/${path}`] = at === 0 && extra ? extra : declarations(one.style, gives)),
    );
    for (const path of wrong) files[`${folder}/${path}`] = declarations(one.style, other);
    // Someone who takes this file for the other one gets the other type.
    if (required) files[`${folder}/${required}`] = declarations(one.style, other);
  };
  all.forEach((one, at) => {
    const name = nameOf(one, at);
    let home = `node_modules/${name}`;
    if (one.place === 'linked') {
      home = `node_modules/.pnpm/${name.replace('/', '+')}@1.0.0/node_modules/${name}`;
      links[`node_modules/${name}`] = home;
    } else if (one.place === 'workspace') {
      home = `packages/pack${at}`;
      links[`node_modules/${name}`] = home;
    } else if (one.place === 'types') {
      files[`node_modules/${name}/package.json`] = JSON.stringify({ name, version: '1.0.0', main: './index.js' });
      files[`node_modules/${name}/index.js`] = 'exports.wrap = (value) => ({ held: value });\n';
      home = `node_modules/@types/${name.replace('@', '').replace('/', '__')}`;
    } else if (one.place === 'above') {
      // Nearer to the files in `src/inner`, which is where they look first.
      put(`src/inner/node_modules/${name}`, name, one, WRONG);
    }
    let extra = '';
    const from = one.passes && at > 0 ? one.passes.which % at : -1;
    if (from >= 0) {
      const source = all[from]!;
      const { own, how } = one.passes!;
      const path = nameOf(source, from);
      if (own) put(`${home}/node_modules/${path}`, path, source, WRONG);
      const named = source.style === 'names';
      if (named && how === 'names') extra = `export { wrap, type Held } from '${path}';\n`;
      else if (named && how === 'all') extra = `export * from '${path}';\n`;
      else if (source.style !== 'default' || named)
        extra = `import type { Held as Far } from '${path}';\nexport type Held<T> = Far<T>;\nexport declare function wrap<T>(value: T): Far<T>;\n`;
    }
    put(home, name, one, RIGHT, one.style === 'names' ? extra : '');
  });

  readers.forEach(({ which, below, how, ending, folder, adds, own, spelling }, at) => {
    const index = which % all.length;
    const one = all[index]!;
    const paths = ['', ...Object.keys(one.layout.below ?? {})];
    const path = own ? `${own.by}${own.path}` : `${nameOf(one, index)}${paths[below % paths.length]}`;
    const from = spelling ? spelled(path, spelling) : path;
    const up = folder === 'src' ? './' : '../';
    const start = `import type { Red } from '${up}shapes.js';\n`;
    const parts: Record<Reader['how'], string> = {
      named: `import { wrap } from '${from}';\nexport const it = (red: Red) => wrap(red).held.id;\n`,
      whole: `import * as pack from '${from}';\nexport const it = (red: Red) => pack.wrap(red).held.id;\n`,
      default: `import pack from '${from}';\nexport const it = (red: Red) => pack(red).held.id;\n`,
      type: `export const it = (one: import('${from}').Held<Red>) => one.held.id;\n`,
      later: `export const it = async (red: Red) => (await import('${from}')).wrap(red).held.id;\n`,
      required: `import pack = require('${from}');\nexport const it = (red: Red) => pack.wrap(red).held.id;\n`,
    };
    const more = adds && !own && !(one.style === 'names' && one.passes) ? additions(path, one.style, at) : '';
    files[`${folder}/use${at}${ending}`] = `${start}${parts[how]}${more}`;
  });
  return { files, links };
}

/** The same text to whoever reads the program, with one character written another way. */
function spelled(text: string, { at, how }: { at: number; how: number }): string {
  const place = at % text.length;
  const code = text.charCodeAt(place).toString(16);
  const ways = [`\\x${code.padStart(2, '0')}`, `\\u${code.padStart(4, '0')}`, `\\u{${code}}`, `\\\n${text[place]}`];
  const way = ways[how] ?? `\\\r\n${text[place]}`;
  return text.slice(0, place) + way + text.slice(place + 1);
}

const shown = ({ files, links }: Installed): string =>
  [
    ...Object.entries(files).map(([path, text]) => `// ${path}\n${text}`),
    ...Object.entries(links).map(([from, to]) => `// ${from} -> ${to}`),
  ].join('\n');
