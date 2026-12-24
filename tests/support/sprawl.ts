import fc from 'fast-check';
import type { Files } from './project.js';

/** How many of everything that an answer lists. */
export interface Sizes {
  /** Functions that call the hub, each in a file of its own, and functions that call those. */
  users: number;
  far: number;
  /** Folders they are spread over. */
  folders: number;
  /** Functions the hub calls, and methods of the class beside it. */
  callees: number;
  members: number;
  unusedFiles: number;
  unusedFunctions: number;
  circles: number;
  copies: number;
  complex: number;
  broken: number;
}

/** Small and large, so that every list is sometimes cut and sometimes whole. */
export const sizes: fc.Arbitrary<Sizes> = fc.record({
  users: fc.nat(240),
  far: fc.nat(90),
  folders: fc.integer({ min: 1, max: 60 }),
  callees: fc.integer({ min: 2, max: 80 }),
  members: fc.nat(450),
  unusedFiles: fc.nat(50),
  unusedFunctions: fc.nat(60),
  circles: fc.nat(15),
  copies: fc.nat(30),
  complex: fc.nat(12),
  broken: fc.nat(12),
});

export const HUB = 'src/hub/core.ts';
export const MAIN = 'src/main.ts';

const range = (length: number): number[] => Array.from({ length }, (_, at) => at);

/** A project where one function has very many users, and with a lot of everything that somebody should clean up. */
export function sprawl(size: Sizes): Files {
  const folder = (at: number): string => `src/area${at % size.folders}/${at % 3 ? 'some-longer-folder-name' : 'view'}`;
  const user = (at: number): string => `${folder(at)}/user-of-the-hub-${at}${at % 5 ? '' : '.test'}`;
  const files: Record<string, string> = {
    [HUB]: [
      ...range(size.callees).map((at) => `import { part${at} } from '../parts/part${at % 7}/part${at}.js';`),
      'export function hub(input: number): number {',
      '  let sum = input;',
      ...range(size.callees).map((at) => `  sum += part${at}(input);`),
      '  return sum;',
      '}',
      'export class Wide {',
      ...range(size.members).map((at) => `  member${at}(input: number): number { return input + ${at}; }`),
      '}',
      ...range(size.unusedFunctions).map((at) => `${at % 2 ? 'export ' : ''}function unused${at}() { return ${at}; }`),
    ].join('\n'),
    [MAIN]: [
      "import { hub, Wide } from './hub/core.js';",
      ...range(size.users).flatMap((at) =>
        at % 5 ? `import { use${at} } from './${user(at).slice(4)}.js';\nuse${at}();` : [],
      ),
      ...range(size.far).map((at) => `import { far${at} } from './far/far${at}.js';\nfar${at}();`),
      ...range(size.circles).map((at) => `import { round${at}x0 } from './round/circle${at}/x0.js';\nround${at}x0();`),
      ...range(size.copies).map((at) => `import { copy${at} } from './copies/copy${at}.js';\ncopy${at}([1]);`),
      ...range(size.complex).map((at) => `import { hard${at} } from './hard.js';\nhard${at}(1);`),
      ...range(size.broken).map((at) => `import './gone/nothing${at}.js';`),
      'const wide = new Wide();',
      ...range(size.members).map((at) => `wide.member${at}(hub(${at}));`),
    ].join('\n'),
  };
  for (const at of range(size.callees))
    files[`src/parts/part${at % 7}/part${at}.ts`] =
      `export const part${at} = (input: number): number => input * ${at};`;
  for (const at of range(size.users))
    files[`${user(at)}.ts`] = [
      `import { hub } from '${'../'.repeat(2)}hub/core.js';`,
      `export function use${at}(): number {`,
      `  return hub(${at})${at % 4 ? '' : ' +\n    hub(1)'};`,
      '}',
      ...(at % 3 ? [] : ['hub(0);']),
    ].join('\n');
  for (const at of range(size.far)) {
    const of = size.users > 0 ? at % size.users : undefined;
    files[`src/far/far${at}.ts`] =
      of === undefined
        ? `export const far${at} = () => ${at};`
        : `import { use${of} } from '../${user(of).slice(4)}.js';\nexport const far${at} = () => use${of}() + ${at};`;
  }
  for (const at of range(size.unusedFiles))
    files[`src/${at % 4 ? 'old' : 'older'}/unused${at}.ts`] = `export const nobody${at} = ${at};\n`;
  for (const at of range(size.circles))
    for (const step of range(2 + (at % 4)))
      files[`src/round/circle${at}/x${step}.ts`] =
        `import { round${at}x${(step + 1) % (2 + (at % 4))} as next } from './x${(step + 1) % (2 + (at % 4))}.js';\n` +
        `export function round${at}x${step}(): unknown { return next; }`;
  for (const at of range(size.copies))
    files[`src/copies/copy${at}.ts`] = [
      `export function copy${at}(list: number[]): number {`,
      '  let total = 0;',
      `  for (const one of list) { if (one > ${at % 4}) total += one * ${at % 4}; else total -= one; }`,
      `  const half = Math.floor(total / 2) + list.length${' + Math.abs(total) - 1'.repeat(at % 4)};`,
      '  return half > 10 ? half : list.map((one) => one + total).filter((one) => one > half).length;',
      '}',
    ].join('\n');
  files['src/hard.ts'] = range(size.complex)
    .map((at) =>
      [
        `export function hard${at}(n: number): number {`,
        ...range(24 + at).map((step) => `  if (n === ${step}) { if (n > ${step}) { return ${step} * ${at}; } }`),
        '  return n;',
        '}',
      ].join('\n'),
    )
    .join('\n');
  const areas = range(size.folders).map((at) => `area${at}`);
  const own = ['hub', 'far', 'parts', 'copies'];
  files['.scipquery.json'] = JSON.stringify({
    architecture: {
      boundaries: [...own, ...areas].map((name) => ({ name, paths: [`src/${name}`] })),
      allowedDependencies: Object.fromEntries([
        ['hub', []],
        ['far', areas.slice(0, 20)],
        ...areas.slice(1).map((area) => [area, ['hub', 'parts']]),
      ]),
      requireCompleteCoverage: true,
      requireCompletePolicy: true,
      requireMinimalPolicy: true,
      maxBoundaryFiles: 3,
    },
  });
  return files;
}

/** The project after somebody worked on it: a little of everything that `review` and `diff-impact` report. */
export function worked(files: Files): Files {
  const later: Record<string, string> = { ...files };
  const change = (file: string, edit: (text: string) => string): void => {
    if (later[file] !== undefined) later[file] = edit(later[file]);
  };
  change(
    HUB,
    (text) => `${text.replace(/input \+ (\d)/g, 'input * $1').replaceAll('unused1', 'renamed1')}\n// The end.`,
  );
  change('src/hard.ts', (text) =>
    text.replaceAll('n === 3', 'n === 3 && n !== 4').replace('n === 5', 'n > 5 || n < 2'),
  );
  for (const file of Object.keys(files)) {
    if (/copy\d*3\.ts$/.test(file)) delete later[file];
    if (/far\d*2\.ts$/.test(file)) change(file, (text) => `import './gone.js';\n${text}`);
    if (/unused\d*4\.ts$/.test(file))
      later[file.replace('unused', 'more')] = (files[HUB] ?? '').replace('function hub', 'function another');
  }
  return later;
}
