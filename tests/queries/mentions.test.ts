import fc from 'fast-check';
import { expect, test } from 'vitest';
import { pathMentions } from '../../src/analysis/file-mentions.js';
import { TestProject } from '../support/project.js';

const PACKAGES = ['shop', 'admin', 'tools'] as const;
const PLUGINS = ['user-admin', 'user-admin-old', 'pay'] as const;
const NAMES = ['shape', 'index', 'run', '(group)/[id]'] as const;

const all = [
  ...PACKAGES.flatMap((folder) => NAMES.map((name) => `packages/${folder}/src/${name}.ts`)),
  ...PLUGINS.map((folder) => `plugins/${folder}/index.ts`),
];

/** What stands before and after. */
type Around = [before: string, after: string];

interface Mentioning {
  /** Where it is written. */
  from: string;
  text: string;
  /** Each file that the text may be about. */
  means: readonly string[];
}

/** Plugins named in a setting, which code loads by their folder. */
const plugInArb: fc.Arbitrary<Mentioning> = fc
  .record({
    folder: fc.constantFrom(...PLUGINS),
    around: fc.constantFrom<Around[]>(["'", "'"], ['"', '"'], ['', ''], ['"the ', '"']),
  })
  .map(({ folder, around: [before, after] }) => ({
    from: 'tool.yml',
    text: `${before}${folder}${after}`,
    means: folder !== 'pay' && before !== '' && before === after ? [`plugins/${folder}/index.ts`] : [],
  }));

const pathArb: fc.Arbitrary<Mentioning> = fc
  .record({
    folder: fc.constantFrom(...PACKAGES),
    name: fc.constantFrom(...NAMES),
    ending: fc.constantFrom('.ts', ''),
    around: fc.constantFrom<Around[]>(['"', '"'], ['run ', ' now'], ['(', ')'], ['', '.'], ['path: ', '']),
    style: fc.constantFrom('root', 'own', 'dotted', 'up', 'absolute', 'end', 'alias', 'anywhere', 'gone'),
  })
  .map(({ folder, name, ending, around: [before, after], style }) => {
    const file = `src/${name}${ending}`;
    const itself = [`packages/${folder}/src/${name}.ts`];
    const alike = PACKAGES.map((one) => `packages/${one}/src/${name}.ts`);
    const [from, path, means] = {
      root: ['tool.yml', `packages/${folder}/${file}`, itself],
      own: [`packages/${folder}/tool.yml`, file, itself],
      dotted: [`packages/${folder}/tool.yml`, `./${file}`, itself],
      up: ['packages/admin/tool.yml', `../${folder}/${file}`, itself],
      absolute: ['tool.yml', `/${folder}/${file}`, itself],
      end: ['tool.yml', `${folder}/${file}`, itself],
      alias: ['tool.yml', `@${folder}/${file}`, alike],
      anywhere: ['tool.yml', file, alike],
      gone: ['tool.yml', `packages/old/${file}`, alike],
    }[style] as [string, string, string[]];
    return { from, text: `${before}${path}${after}`, means };
  });

test('a path in some text stands for the file it leads to, or else for all that end like it, and a name for a plugin', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.oneof({ weight: 3, arbitrary: pathArb }, { weight: 1, arbitrary: plugInArb }), {
        minLength: 1,
        maxLength: 4,
      }),
      fc.subarray(all, { minLength: 1 }),
      async (mentioning, asked) => {
        const written = new Map<string, string[]>();
        for (const { from, text } of mentioning) written.set(from, [...(written.get(from) ?? ['# tool']), text]);
        const project = new TestProject({
          ...Object.fromEntries(all.map((file) => [file, 'export {};\n'])),
          ...Object.fromEntries([...written].map(([from, lines]) => [from, lines.join('\n')])),
        });
        try {
          const found = pathMentions(
            project.root,
            { files: asked, folders: [], byFolder: true },
            { isKnown: () => false, isCode: () => true },
          ).files;
          const meant = new Set(mentioning.flatMap(({ means }) => means));
          expect([...found.keys()].sort()).toEqual(asked.filter((file) => meant.has(file)).sort());
          for (const [file, { from, line }] of [...found].map(
            ([one, at]) => [one, { ...at, from: at.file }] as const,
          )) {
            const text = written.get(from)![line];
            expect(mentioning.some((one) => one.from === from && one.text === text && one.means.includes(file))).toBe(
              true,
            );
          }
        } finally {
          await project.delete();
        }
      },
    ),
  );
});
