import { realpathSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import fc from 'fast-check';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { namedFilePairs, projectImports } from '../../src/storage/file-imports.js';
import { withProject, type Files } from '../support/project.js';

const FOLDERS = ['src', 'src/made', 'lib', 'lib/part'];
const PLATFORMS = ['.web', '.native', '.ios', '.android', '.macos', '.windows'];
const ENDINGS = ['.ts', '.tsx', '.d.ts'];

const file = fc
  .tuple(
    fc.constantFrom(...FOLDERS),
    fc.constantFrom('a', 'b', 'a/index', 'b/index'),
    fc.constantFrom('', '', '', ...PLATFORMS),
    fc.constantFrom(...ENDINGS, '.json'),
  )
  .map(([folder, name, platform, ending]) => `${folder}/${name}${ending === '.json' ? '' : platform}${ending}`);

const IMPORTERS = ['src/page.ts', 'src/made/page.native.ts', 'lib/part/page.web.tsx'];
const specifier = fc
  .tuple(
    fc.constantFrom('./', '../', '../part/', '../../lib/', '../made/', '@/', '~/'),
    fc.constantFrom('a', 'b', 'a.js', 'a/index', 'b.json'),
    fc.constantFrom('', '', '', '', '?again', '?raw', '?worker&inline'),
  )
  .map((parts) => parts.join(''));

const settings = fc.record(
  {
    moduleSuffixes: fc.constantFrom(['.web', ''], ['.ios', '.native', '']),
    rootDirs: fc.constantFrom(['src', 'lib'], ['.', './src/made'], ['src', 'src/made', 'lib/part']),
    paths: fc.constantFrom(
      { '@/*': ['./src/*'], '~/*': ['./src/made/*', './lib/*'] },
      { '@/*': ['./lib/part/../*'] },
      { '@/*': ['./src/*'], '@/a': ['./lib/b'] },
      { '@/*': ['./src/*'], '~/*': ['./lib/*'], '@/a/*': ['./lib/b/*', './lib/part/a/*'] },
    ),
  },
  { requiredKeys: [] },
);

const options = {
  target: 'es2022',
  module: 'esnext',
  moduleResolution: 'bundler',
  moduleDetection: 'force',
  jsx: 'preserve',
  strict: true,
  noEmit: true,
  types: [],
};

test('an import leads where the compiler takes it, else to what a bundler would find, else nowhere', async () => {
  await fc.assert(
    fc.asyncProperty(
      settings,
      fc.uniqueArray(file, { minLength: 1, maxLength: 12 }),
      fc.uniqueArray(specifier, { minLength: 1, maxLength: 8 }),
      async (chosen, others, specifiers) => {
        const files: Files = {
          'tsconfig.json': JSON.stringify({ compilerOptions: { ...options, ...chosen } }),
          ...Object.fromEntries(others.map((path) => [path, path.endsWith('.json') ? '{}' : 'export {};\n'])),
          ...Object.fromEntries(
            IMPORTERS.map((path) => [path, specifiers.map((text) => `import '${text}';\n`).join('')]),
          ),
        };
        await withProject(files, (db, { root }) => {
          const real = realpathSync.native(root);
          const config = { compilerOptions: { ...options, ...chosen } };
          const { options: read } = ts.parseJsonConfigFileContent(
            config,
            ts.sys,
            real,
            {},
            join(real, 'tsconfig.json'),
          );
          const isThere = new Set(others);
          const imports = projectImports(db);
          const named = namedFilePairs(db);
          /** Where the import may lead, before any ending. */
          const placesOf = (importer: string, text: string): string[] => {
            if (!text.startsWith('.')) {
              const [pattern, targets] = Object.entries((chosen.paths ?? {}) as Record<string, string[]>)
                .filter(([key]) => key === text || (key.endsWith('*') && text.startsWith(key.slice(0, -1))))
                .sort(
                  ([left], [right]) => Number(right === text) - Number(left === text) || right.length - left.length,
                )[0] ?? ['', []];
              return targets.map((to) => posix.normalize(to.replace('*', text.slice(pattern.length - 1))));
            }
            const place = posix.join(posix.dirname(importer), text);
            const roots = (chosen.rootDirs ?? []).map((one) => posix.normalize(one));
            const below = (root: string): boolean => root === '.' || place.startsWith(`${root}/`);
            const home = roots.filter(below).sort((left, right) => right.length - left.length)[0];
            if (home === undefined) return [place];
            const rest = home === '.' ? place : place.slice(home.length + 1);
            return [place, ...roots.filter((root) => root !== home).map((root) => posix.join(root, rest))];
          };
          const compiler = (importer: string, text: string): string | null => {
            const found = ts.resolveModuleName(text, join(real, importer), read, ts.sys).resolvedModule;
            return found ? relative(real, found.resolvedFileName).replaceAll('\\', '/') : null;
          };
          for (const importer of IMPORTERS)
            specifiers.forEach((text, line) => {
              const [path, query] = text.split('?') as [string, string?];
              const at = { importer, text };
              const found = imports.find((one) => one.file === importer && one.line === line);
              const places = placesOf(importer, path);
              const plain = compiler(importer, path);
              const isData = places.some((place) =>
                [place, `${place}.json`, `${place}/index.json`].some((one) => isThere.has(one)),
              );
              const other = query && query !== 'again';
              if (other && plain?.endsWith('.json') === false) {
                expect({ ...at, found }).toEqual({ ...at, found: undefined });
                expect(named).toContainEqual({ from: importer, to: plain });
                return;
              }
              if (plain && !other) {
                expect({ ...at, leads: found?.target }).toEqual({ ...at, leads: plain });
                return;
              }
              const variants = places.flatMap((place) =>
                [place, `${place}/index`].flatMap((one) =>
                  PLATFORMS.flatMap((platform) => ENDINGS.map((ending) => `${one}${platform}${ending}`)),
                ),
              );
              const some = query ? [] : variants.filter((one) => isThere.has(one));
              if (some.length > 0 && !plain) {
                expect(some).toContain(found?.target);
                const own = PLATFORMS.find((platform) => posix.basename(importer).includes(`${platform}.`));
                const first = places.find((place) => some.some((one) => one.startsWith(place)))!;
                const best = some.filter((one) => one.startsWith(first) && own && one.includes(own));
                if (best.length > 0) expect(best).toContain(found?.target);
                return;
              }
              const leads = places.length === 0 ? 'package' : isData ? 'asset' : 'nowhere';
              expect({ ...at, leads: found?.destination }).toEqual({ ...at, leads });
            });
        });
      },
    ),
  );
});
