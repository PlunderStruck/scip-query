import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { dead } from '../../src/queries/cleanup/dead.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

/** Paths in a package. Two that differ in their ending only are common: `index.js` for `require`, `index.mjs` for `import`. */
const sources = fc.uniqueArray(
  fc
    .tuple(
      fc.constantFrom('', 'src/', 'src/features/', 'features/', 'features/deep/'),
      fc.constantFrom('index', 'one', 'two'),
      fc.constantFrom('.js', '.mjs', '.ts'),
    )
    .map((parts) => parts.join('')),
  { minLength: 2, maxLength: 9 },
);

const PATTERNS = [
  './*',
  './*.js',
  './src/*',
  './src/*.js',
  './features/*',
  './features/*/index.js',
  './src/features/*',
];
const COMPILED_PATTERNS = ['./dist/*', './dist/*.js', './dist/features/*.js'];
const SHIPPED = ['src', 'src/', 'src/**', 'src/features/', 'features', 'features/*', 'dist', 'index.js'];

type Target = string | { import?: string; require?: string; default?: string };
interface Case {
  folder: string;
  files: readonly string[];
  compiled: boolean;
  exported: Readonly<Record<string, Target>> | null;
  main: string | null;
  shipped: readonly string[] | null;
  isPrivate: boolean;
  /** Files of which a program next to the package uses the export. */
  used: readonly string[];
}

const packages: fc.Arbitrary<Case> = fc.tuple(sources, fc.boolean()).chain(([files, compiled]) => {
  const built = compiled ? files.filter((file) => file.startsWith('src/')).map(toCompiled) : [];
  const exact = fc.constantFrom(...[...files, ...built].map((file) => `./${file}`));
  // Without such a file in the source, the compiled ones may come from anywhere.
  const patterns = built.some((file) => file.startsWith('dist/features/')) ? COMPILED_PATTERNS : [];
  const pattern = fc.constantFrom(...PATTERNS, ...patterns, './styles/*.css');
  const target = (one: fc.Arbitrary<string>): fc.Arbitrary<Target> =>
    fc.oneof(one, fc.record({ import: one, require: one, default: one }, { requiredKeys: [] }));
  return fc.record({
    folder: fc.constantFrom('', 'packages/lib'),
    files: fc.constant(files),
    compiled: fc.constant(compiled),
    exported: fc.option(
      fc.record(
        { '.': target(exact), './one': target(exact), './*': target(pattern), './features/*': target(pattern) },
        { requiredKeys: [] },
      ),
      { freq: 4 },
    ),
    main: fc.option(exact),
    shipped: fc.option(fc.uniqueArray(fc.constantFrom(...SHIPPED), { maxLength: 4 })),
    isPrivate: fc.boolean(),
    // An import of `one.js` can also mean the `one.ts` beside it.
    used: fc
      .subarray(files.filter((file) => files.filter((other) => stem(other) === stem(file)).length === 1))
      .map((some) => some.slice(0, 2)),
  });
});

const ENDING = /\.[^./]+$/;
const toCompiled = (file: string): string => file.replace(/^src\//, 'dist/').replace(ENDING, '.js');
const stem = (file: string): string => file.replace(ENDING, '');

/** npm takes a folder with all that is in it. */
const isShipped = (file: string, shipped: Case['shipped']): boolean =>
  !shipped || shipped.some((place) => file === place || `${file}/`.startsWith(`${place.replace(/[/*]+$/, '')}/`));

/**
 * What Node.js finds when somebody asks for a path of the package, with every target taken by itself, and whether
 * package.json names the file and not only a pattern that it fits.
 */
function reachable({ files, compiled, exported, main, shipped }: Case): Map<string, { isNamed: boolean }> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'scip-query-test-')));
  try {
    const built = compiled ? files.filter((file) => file.startsWith('src/')) : [];
    // TypeScript may also have been compiled in place.
    const all = [...new Set([...files, ...files.map((file) => file.replace(/ts$/, 'js')), ...built.map(toCompiled)])];
    const place = join(home, 'node_modules/lib');
    for (const file of all) {
      mkdirSync(dirname(join(place, file)), { recursive: true });
      writeFileSync(join(place, file), '');
    }
    const found = new Map<string, { isNamed: boolean }>();
    let asked = 0;
    const ask = (manifest: object, names: Iterable<string>, target: string): void => {
      // Node.js remembers a package.json that it read.
      const name = `lib${(asked += 1)}`;
      const copy = join(home, 'node_modules', name);
      mkdirSync(copy);
      for (const file of all) {
        mkdirSync(dirname(join(copy, file)), { recursive: true });
        writeFileSync(join(copy, file), '');
      }
      writeFileSync(join(copy, 'package.json'), JSON.stringify({ name, ...manifest }));
      const { resolve } = createRequire(join(home, 'consumer.js'));
      for (const path of names) {
        let file: string;
        try {
          file = relative(copy, resolve(name + path)).replaceAll('\\', '/');
        } catch {
          continue;
        }
        // `./*` keeps old deep imports working. It does not make an interface of everything that was compiled.
        if (target.startsWith('./*') && !(isShipped(file, shipped) && !file.startsWith('dist/'))) continue;
        for (const one of [file, ...built.filter((source) => toCompiled(source) === file)])
          found.set(one, { isNamed: !target.includes('*') || Boolean(found.get(one)?.isNamed) });
      }
    };
    const parts = new Set(
      all.flatMap((file) =>
        file.split('/').flatMap((_, at, all) => {
          const rest = all.slice(at).join('/');
          return [rest, stem(rest), dirname(rest)];
        }),
      ),
    );
    if (exported)
      for (const [key, target] of Object.entries(exported))
        for (const one of typeof target === 'string' ? [target] : Object.values(target))
          ask(
            { exports: { [key]: one } },
            key.includes('*') ? [...parts].map((part) => key.slice(1).replace('*', part)) : [key.slice(1)],
            one,
          );
    if (main !== null || !exported) ask(main === null ? {} : { main }, [''], main ?? 'index.js');
    return found;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('dead takes what others can ask a published package for as used, and with `published` only what the project uses', async () => {
  await fc.assert(
    fc.asyncProperty(packages, async (one) => {
      const { folder, files, exported, main, shipped, isPrivate, used } = one;
      const inFolder = (file: string): string => (folder ? `${folder}/${file}` : file);
      const manifest = {
        name: 'lib',
        ...(isPrivate && { private: true }),
        ...(exported && { exports: exported }),
        ...(main !== null && { main }),
        ...(shipped && { files: shipped }),
      };
      const text = Object.fromEntries(
        files.map((file, at) => [
          inFolder(file),
          `export const value${at} = ${at};\nexport const spare${at} = ${at};\n`,
        ]),
      );
      const program = used.map((file) => {
        const path = inFolder(file).replace(/\.ts$/, '.js');
        return `import { value${files.indexOf(file)} } from '../${path}';\nconsole.log(value${files.indexOf(file)});\n`;
      });
      const project = {
        ...text,
        [inFolder('package.json')]: JSON.stringify(manifest),
        'app/main.ts': program.join(''),
      };
      await withProject(project, (db) => {
        const open = reachable(one);
        // A list of files that names one says that it is meant for others.
        for (const place of shipped ?? []) if (ENDING.test(place)) open.set(place, { isNamed: true });
        // `index.mjs` beside an `index.js` that package.json names may be the same for `import`, so it is not worth a report.
        const isUnclear = (file: string): boolean =>
          [...open].some(
            ([other, { isNamed }]) =>
              other !== file &&
              stem(other) === stem(file) &&
              (!open.has(file) || (isNamed && !open.get(file)!.isNamed)),
          );
        for (const published of [false, true]) {
          const { openPackages, ...found } = dead(db, { published });
          const reported = new Set(found.files.map(({ file }) => file));
          const listed = new Set([...reported, ...found.mentionedFiles.map(({ file }) => file)]);
          expect(new Set(found.mentionedFiles.map(({ mention }) => mention.file)).size).toBeLessThanOrEqual(1);
          const unneeded = new Set([...listed, ...found.declarations.map(({ file }) => file)]);
          const offered = new Set(found.published.map(({ file }) => file));
          for (const file of used.filter((one) => !isUnclear(one))) {
            // The package offers it to the program, unless the program is part of the package.
            const isForProgram = folder !== '' || !open.get(file)?.isNamed;
            const stays = open.has(file) && (isPrivate ? !isForProgram : !published);
            const isSpare = ({ name }: { name: string }): boolean => name === `spare${files.indexOf(file)}`;
            expect([found.declarations.some(isSpare), found.published.some(isSpare)]).toEqual([
              !stays,
              stays && !isPrivate,
            ]);
          }
          for (const file of files) {
            const place = inFolder(file);
            if (used.includes(file)) expect(listed).not.toContain(place);
            else if (isUnclear(file)) continue;
            else if (!open.has(file)) expect([listed.has(place), offered.has(place)]).toEqual([true, false]);
            else if (isPrivate)
              expect([listed.has(place), offered.has(place)]).toEqual([!open.get(file)!.isNamed, false]);
            else if (!published) expect([unneeded.has(place), offered.has(place)]).toEqual([false, true]);
            else expect([unneeded.has(place), offered.has(place)]).toEqual([true, false]);
            // A program stays, whatever becomes of its exports.
            if (published && open.get(file)?.isNamed) expect(reported).not.toContain(place);
          }
          // Without `exports`, Node.js gives anybody any file, so whoever deletes one has to know.
          const loadable =
            shipped &&
            !exported &&
            !isPrivate &&
            files.some((file) => unneeded.has(inFolder(file)) && isShipped(file, shipped));
          expect(openPackages).toEqual(loadable ? ['lib'] : []);
        }
      });
    }),
    { numRuns: RUNS },
  );
});
