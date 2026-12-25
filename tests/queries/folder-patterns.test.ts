import { matchesGlob } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { CodeFolders, folderLoads } from '../../src/analysis/folder-loads.js';

const folderNames = fc.constantFrom('jobs', 'server', 'plugins', 'users');
const files = fc.uniqueArray(
  fc
    .tuple(
      fc.array(folderNames, { maxLength: 3 }),
      fc.constantFrom('mail', 'users', 'sync.job', 'mail.job', 'index'),
      fc.constantFrom('.ts', '.js', '.tsx'),
    )
    .map(([folders, name, ending]) => [...folders, name + ending].join('/')),
  { minLength: 1, maxLength: 12 },
);
const endings = fc.constantFrom('.ts', '.js', '.{ts,js}', '{.ts,.js}');
const patterns = fc
  .tuple(
    fc.array(fc.oneof(folderNames, fc.constantFrom('*', '**', '{jobs,plugins}', '{jobs,server/plugins}')), {
      minLength: 1,
      maxLength: 3,
    }),
    fc.constantFrom('*', '*.job', 'mail', '{mail,users}', '**/*.job', '**/*', '**/index'),
    endings,
  )
  .map(([folders, name, ending]) => [...folders, name + ending].join('/'))
  // `**/*.ts` and `**/mail.ts` say too little.
  .filter((pattern) => /[a-z].*\/|\*\.job/.test(pattern));

const foundBy = (path: string, all: readonly string[], isHanded = true): string[] => [
  ...new Set(
    folderLoads(new CodeFolders(all, all, () => false), [{ file: 'main.ts', line: 0, path, isHanded }]).flatMap(
      (load) => load.files,
    ),
  ),
];

test('a pattern stands for at least the files a glob finds, and only for some with the folders it names', async () => {
  await fc.assert(
    fc.asyncProperty(files, patterns, fc.boolean(), async (all, pattern, isHanded) => {
      const found = foundBy(`./${pattern}`, all, isHanded);
      expect(found).toEqual(expect.arrayContaining(all.filter((file) => matchesGlob(file, pattern))));
      const named = pattern.split('/').filter((step) => /^\w+$/.test(step));
      for (const file of found) expect(file.split('/')).toEqual(expect.arrayContaining(named));
    }),
  );
});

test('a folder of compiled files stands for the one with their sources', async () => {
  const outputs = fc.constantFrom('dist', 'build', 'out', 'lib');
  await fc.assert(
    fc.asyncProperty(files, outputs, fc.boolean(), async (all, output, isInSource) => {
      const sources = all.map((file) => (isInSource ? `src/${file}` : file));
      for (const file of sources.filter((one) => one.includes('/jobs/') || one.startsWith('jobs/')))
        expect(foundBy(`./${output}/**/jobs/**/*.*`, sources)).toContain(file);
    }),
  );
});

test('any text in the place of a pattern does no harm', async () => {
  const step = fc.oneof(
    fc.string({ maxLength: 6 }),
    fc.constantFrom('*', '**', '{', '}', '{a,b', '(', '[', '\\', '!x'),
  );
  await fc.assert(
    fc.asyncProperty(files, fc.array(step, { maxLength: 5 }), fc.boolean(), async (all, steps, isRooted) => {
      expect(all).toEqual(expect.arrayContaining(foundBy((isRooted ? './' : '') + steps.join('/'), all)));
    }),
  );
});
