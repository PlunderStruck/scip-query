import fc from 'fast-check';
import { expect, test } from 'vitest';
import { dead } from '../../src/queries/cleanup/dead.js';
import { type Files, withProject } from '../support/project.js';

const PLATFORMS = ['native', 'web'] as const;
type Platform = (typeof PLATFORMS)[number];

/** Something the program shows, made for each platform in a way of its own. */
interface Part {
  /** What the program calls it. */
  name: string;
  /** What it is called where it is made, by platform. */
  own: Readonly<Record<Platform, string>>;
  /** How the program comes by it. */
  way: 'its own file' | 'a list of names' | 'a list of files' | 'default';
  isUsed: boolean;
  isClass: boolean;
}

const WAYS = ['its own file', 'a list of names', 'a list of files', 'default'] as const;
const parts: fc.Arbitrary<readonly Part[]> = fc
  .array(
    fc.record({
      way: fc.constantFrom(...WAYS),
      isUsed: fc.boolean(),
      isClass: fc.boolean(),
      renamed: fc.constantFrom<Platform | null>('native', 'web', null),
    }),
    { minLength: 1, maxLength: 6 },
  )
  .map((all) =>
    all.map(({ way, renamed, ...rest }, at) => {
      const name = `Part${at}`;
      const isNamed = way === 'a list of names' || way === 'default';
      const own = (platform: Platform): string => (isNamed && renamed === platform ? `${name}Impl` : name);
      return { ...rest, name, way, own: { native: own('native'), web: own('web') } };
    }),
  );

const fileOf = ({ name, way }: Part, platform: Platform): string =>
  way === 'its own file' ? `src/ui/${name}.${platform}.ts` : `src/ui/${platform}/${name}.ts`;

function declare({ own, way, isClass }: Part, platform: Platform): string {
  const name = own[platform];
  const start = way === 'default' ? 'export default' : 'export';
  return isClass
    ? `${start} class ${name} {\n  show(): string {\n    return '${platform}';\n  }\n}\n`
    : `${start} function ${name}(): string {\n  return '${platform}';\n}\n`;
}

function passOn(part: Part, platform: Platform): string {
  const own = part.way === 'default' ? 'default' : part.own[platform];
  const from = `from './${platform}/${part.name}';`;
  if (part.way === 'a list of files') return `export * ${from}`;
  return `export { ${own === part.name ? own : `${own} as ${part.name}`} } ${from}`;
}

function filesOf(all: readonly Part[], suffixes: readonly string[]): Files {
  const listed = all.filter(({ way }) => way !== 'its own file');
  const used = all.filter(({ isUsed }) => isUsed);
  const names = used.filter((one) => listed.includes(one)).map(({ name }) => name);
  return {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        strict: true,
        types: [],
        moduleSuffixes: suffixes,
      },
    }),
    'src/main.ts': [
      `import { ${names.join(', ')} } from './ui/index';`,
      ...used.filter((one) => !listed.includes(one)).map(({ name }) => `import { ${name} } from './ui/${name}';`),
      ...used.map(({ name, isClass }) => `console.log(${isClass ? `new ${name}().show()` : `${name}()`});`),
      'console.log(1);',
    ].join('\n'),
    ...Object.fromEntries(
      PLATFORMS.flatMap((platform) => [
        [`src/ui/index.${platform}.ts`, [...listed.map((one) => passOn(one, platform)), 'export {};\n'].join('\n')],
        ...all.map((one) => [fileOf(one, platform), declare(one, platform)]),
      ]),
    ),
  };
}

test('what one platform needs stays on the others, and what none needs goes from all', async () => {
  const suffixes = fc.constantFrom(['.native', ''], ['.web', ''], ['.ios', '.native', '']);
  await fc.assert(
    fc.asyncProperty(parts, suffixes, (all, order) =>
      withProject(filesOf(all, order), (db) => {
        const { files, declarations } = dead(db);
        const gone = new Set([...files, ...declarations].map(({ file }) => file));
        for (const part of all)
          for (const platform of PLATFORMS)
            expect(`${fileOf(part, platform)} ${gone.has(fileOf(part, platform)) ? 'goes' : 'stays'}`).toBe(
              `${fileOf(part, platform)} ${part.isUsed ? 'stays' : 'goes'}`,
            );
      }),
    ),
  );
});
