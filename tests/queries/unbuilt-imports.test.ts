import fc from 'fast-check';
import { expect, test } from 'vitest';
import { health } from '../../src/queries/health/health.js';
import { review } from '../../src/queries/health/review.js';
import { withProject } from '../support/project.js';

/** Lines of a .gitignore, with the files of which each says that something makes them. */
const PATTERNS: Readonly<Record<string, (folder: string, name: string, ending: string) => boolean>> = {
  'dist/': (folder) => folder.split('/').includes('dist'),
  '/src/made': (folder) => `${folder}/`.startsWith('src/made/'),
  '*.gen.ts': (_, name) => name.endsWith('.gen'),
  // `../src/lib` may stand for a folder.
  lib: (folder, name, ending) => [...folder.split('/'), name + ending].includes('lib'),
  'src/client.ts': (folder, name) => folder === 'src' && name === 'client',
  // These are about what the project's own files are compiled to.
  '*.js': () => false,
  '**/*.d.ts': () => false,
  'src/**/*.jsx': () => false,
  '*.log': () => false,
};

const lost = fc.record({
  folder: fc.constantFrom('src', 'src/made', 'src/made/deep', 'packages/ui/dist', 'dist', 'packages/ui/lib', 'other'),
  name: fc.constantFrom('client', 'routes.gen', 'lib', 'index', 'main'),
  ending: fc.constantFrom('', '', '.js'),
});

const specifierOf = ({ folder, name, ending }: { folder: string; name: string; ending: string }): string =>
  `../${folder}/${name}${ending}`;

test('an import of a missing file is broken, unless git ignores that file and so something makes it', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(lost, { minLength: 1, maxLength: 10, selector: specifierOf }),
      fc.subarray(Object.keys(PATTERNS)),
      fc.constantFrom('git', 'late', 'none'),
      async (all, patterns, repository) => {
        const imports = all.map((one) => `import '${specifierOf(one)}';\n`).join('');
        const files = {
          '.gitignore': `${patterns.join('\n')}\n`,
          'src/start.ts': "import './$types';\nexport const start = 1;\n",
          ...(repository === 'late' ? {} : { 'src/page.ts': imports }),
        };
        const isMade = ({ folder, name, ending }: (typeof all)[number]): boolean =>
          repository !== 'none' && patterns.some((pattern) => PATTERNS[pattern]!(folder, name, ending));
        const broken = all
          .filter((one) => !isMade(one))
          .map((one) => `broken-dependency:src/page.ts:${specifierOf(one)}`);
        await withProject(
          files,
          async (_, project) => {
            if (repository === 'late') project.write({ 'src/page.ts': imports });
            await project.index();
            const db = project.open();
            try {
              const report = health(db);
              expect(report.findings.map(({ id }) => id).sort()).toEqual(broken.sort());
              expect(report.unbuiltImports).toBe(all.length - broken.length + 1);
              if (repository === 'none') return;
              const found = review(db).findings.map(({ id, change }) => `${change} ${id}`);
              expect(found.sort()).toEqual(repository === 'late' ? broken.map((id) => `new ${id}`).sort() : []);
            } finally {
              db.close();
            }
          },
          (project) => {
            if (repository !== 'none') project.commitAll();
          },
        );
      },
    ),
  );
});
