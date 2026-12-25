import fc from 'fast-check';
import type { Files } from './project.js';

/**
 * Programs where one file loads another in every way that names nothing of it, or only some of it. Each loaded file has a
 * function that it exports by name, perhaps one by default, and perhaps code that runs when it loads. Each of them calls a
 * step of its own, so which steps a loader leads to says what of the file it was found to run.
 */
export interface LoadedFiles {
  [fc.toStringMethod]: () => string;
  files: Files;
  loaders: {
    /** What to ask for. */
    selector: string;
    /** Its name in a trace. */
    name: string;
    file: string;
    /** The steps it leads to for certain, and those that only a path leads to. */
    steps: string[];
    perhaps: string[];
    /** The file whose path stands there, and whether an import names it. */
    target: string;
    relation: 'import' | 'path';
  }[];
  /** Functions of the loaded files, and which files use them without naming them. */
  taken: { selector: string; by: string[] }[];
  steps: string[];
}

/** What of a file a way of loading it runs: what runs when it loads, its default export, and what it exports by name. */
interface Way {
  code: (at: number, file: string) => string;
  loads: boolean;
  default: boolean;
  /** `one`: the code names it. `any`: it does when nobody names it. */
  named: 'one' | 'any' | 'none';
  /** The file is in a folder of its own, for a path that leads to all of it. */
  apart?: true;
  /** Something other than an import names the file. */
  byPath?: true;
  /** That does nothing with it. */
  isPath?: true;
  /** Nothing but its module is there to ask for. */
  isModule?: true;
}

const all = { loads: true, default: true, named: 'any' } as const;
const file = { loads: true, default: false, named: 'none' } as const;

const WAYS: Readonly<Record<string, Way>> = {
  bare: { ...file, isModule: true, code: (_, to) => `import '${to}';` },
  lazy: { ...all, named: 'none', code: (at, to) => `export const L${at} = lazy(() => import('${to}'));` },
  later: {
    ...all,
    code: (at, to) => `export async function L${at}() {\n  const it = await import('${to}');\n  lazy(it);\n}`,
  },
  taken: {
    ...file,
    named: 'one',
    code: (at, to) =>
      `export async function L${at}() {\n  const { named${at} } = await import('${to}');\n  named${at}();\n}`,
  },
  member: {
    ...file,
    named: 'one',
    code: (at, to) => `export async function L${at}() {\n  (await import('${to}')).named${at}();\n}`,
  },
  required: { ...file, code: (at, to) => `export function L${at}() {\n  require('${to}');\n}` },
  worker: {
    ...file,
    byPath: true,
    code: (at, to) => `export const L${at} = () => new Worker(new URL('${to}.ts', import.meta.url));`,
  },
  imported: {
    ...file,
    byPath: true,
    code: (at, to) => `import W${at} from '${to}?worker';\nexport const L${at} = () => new W${at}();`,
    isModule: true,
  },
  forked: {
    ...file,
    byPath: true,
    code: (at, to) =>
      `const script${at} = path.join(__dirname, '${to}.js');\nexport function L${at}() {\n  fork(script${at});\n}`,
  },
  spawned: {
    ...file,
    byPath: true,
    code: (at, to) => `export function L${at}() {\n  spawn('node', ['${to}.js', '--now']);\n}`,
  },
  pattern: {
    ...all,
    apart: true,
    byPath: true,
    code: (at, to) => `export const L${at} = (name: string) => import(\`${to.replace(/\/\w+$/, '')}/\${name}.ts\`);`,
  },
  handed: {
    ...all,
    code: (at, to) => `import * as all${at} from '${to}';\nexport function L${at}() {\n  lazy(all${at});\n}`,
  },
  path: { ...file, byPath: true, isPath: true, code: (at, to) => `export const L${at} = () => ['${to}.ts'];` },
};

const DEFAULTS: Readonly<Record<string, (at: number) => string>> = {
  none: () => '',
  function: (at) => `export default function main${at}() {\n  default${at}();\n}`,
  value: (at) => `const main${at} = () => default${at}();\nexport default main${at};`,
  unnamed: (at) => `export default () => default${at}();`,
  wrapped: (at) => `function main${at}() {\n  default${at}();\n}\nexport default lazy(main${at});`,
};

/** Ways a file does something when it loads. */
const STARTS: Readonly<Record<string, (at: number) => string>> = {
  no: () => '',
  directly: (at) => `start${at}();`,
  main: (at) => `async function run${at}() {\n  start${at}();\n}\nvoid run${at}();`,
  value: (at) => `const make${at} = () => start${at}();\nexport const made${at} = make${at}();`,
  class: (at) => `class Run${at} {\n  constructor() {\n    start${at}();\n  }\n}\nnew Run${at}();`,
  handed: (at) => `process.on('message', () => start${at}());`,
};

const loaded = fc.record({
  way: fc.constantFrom(...Object.keys(WAYS)),
  byDefault: fc.constantFrom(...Object.keys(DEFAULTS)),
  starts: fc.constantFrom(...Object.keys(STARTS)),
  /** Who else uses what it exports by name. */
  user: fc.constantFrom('nobody', 'nobody', 'test', 'other'),
  /** What a file in between passes on. */
  between: fc.constantFrom('nothing', 'nothing', 'default', 'all'),
});

const HEAD = `import { fork, spawn } from 'node:child_process';
import path from 'node:path';
declare function lazy(what: unknown): unknown;
`;

export const loadedFiles: fc.Arbitrary<LoadedFiles> = fc.array(loaded, { minLength: 1, maxLength: 5 }).map((all) => {
  const files: Record<string, string> = {
    'tsconfig.json': '{ "compilerOptions": { "module": "esnext" }, "include": ["src"] }',
  };
  const steps = all.flatMap((_, at) => [`start${at}`, `default${at}`, `step${at}`]);
  files['src/steps.ts'] = steps.map((name) => `export function ${name}() {}\n`).join('');
  const loaders = all.map(({ way: name, byDefault, starts, user, between }, at) => {
    const way = WAYS[name]!;
    const folder = way.apart ? `src/part${at}` : 'src';
    const isBetween = between !== 'nothing' && way.default && !way.apart && !['none', 'wrapped'].includes(byDefault);
    const own = isBetween ? `src/deep/t${at}` : `${folder}/t${at}`;
    const up = own.includes('/deep/') || way.apart ? '../' : './';
    files[`${own}.ts`] = [
      `import { start${at}, default${at}, step${at} } from '${up}steps';`,
      'declare function lazy(what: unknown): unknown;',
      `export function named${at}() {\n  step${at}();\n}`,
      DEFAULTS[byDefault]!(at),
      STARTS[starts]!(at),
    ].join('\n');
    if (isBetween)
      files[`src/t${at}.ts`] =
        `export { default } from './deep/t${at}';\n${between === 'all' ? `export * from './deep/t${at}';\n` : ''}`;
    files[`src/l${at}.ts`] = `${HEAD}${way.code(at, `./${folder.slice(4)}${way.apart ? '/' : ''}t${at}`)}\n`;
    const use = `import { named${at} } from '../${own}';\nexport const again${at} = () => named${at}();\n`;
    if (user === 'other') files[`other/o${at}.ts`] = use;
    if (user === 'test') files[`test/o${at}.test.ts`] = use;
    const isNamed =
      way.named === 'one' || (way.named === 'any' && user !== 'other' && !(isBetween && between === 'default'));
    // What a function made is among what the file in between passes on.
    const isMadeGiven = starts === 'value' && between === 'all' && way.named === 'any';
    const reached = [
      ...(way.loads && starts !== 'no' && (!isBetween || isMadeGiven) ? [`start${at}`] : []),
      ...(way.default && byDefault !== 'none' ? [`default${at}`] : []),
      ...(byDefault === 'wrapped' && !way.default ? [`default${at}`] : []),
      ...(isNamed ? [`step${at}`] : []),
    ];
    const place = way.isModule
      ? { selector: `src/l${at}.ts`, name: '(module level)' }
      : { selector: `src/l${at}.ts/L${at}`, name: `L${at}` };
    return {
      ...place,
      file: `src/l${at}.ts`,
      target: `${folder}/t${at}.ts`,
      relation: way.byPath ? ('path' as const) : ('import' as const),
      taken: [
        { selector: `${own}.ts/named${at}`, isTaken: isNamed && way.named === 'any' },
        ...(byDefault === 'function' ? [{ selector: `${own}.ts/main${at}`, isTaken: way.default }] : []),
      ].map(({ selector, isTaken }) => ({ selector, by: isTaken ? [`src/l${at}.ts`] : [] })),
      steps: way.isPath ? [] : reached.sort(),
      perhaps: way.isPath ? reached.sort() : [],
    };
  });
  const taken = loaders.flatMap((loader) => loader.taken);
  return {
    files,
    loaders,
    steps,
    taken,
    [fc.toStringMethod]: () => JSON.stringify(files, null, 2).replaceAll('\\n', '\n'),
  };
});
