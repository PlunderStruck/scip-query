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
  });
});

const ENDING = /\.[^./]+$/;
const toCompiled = (file: string): string => file.replace(/^src\//, 'dist/').replace(ENDING, '.js');
const stem = (file: string): string => file.replace(ENDING, '');

/** npm takes a folder with all that is in it. */
const isShipped = (file: string, shipped: Case['shipped']): boolean =>
  !shipped || shipped.some((place) => file === place || `${file}/`.startsWith(`${place.replace(/[/*]+$/, '')}/`));

/** What Node.js finds when somebody asks for a path of the package, with every target taken by itself. */
function reachable({ files, compiled, exported, main, shipped }: Case): Set<string> {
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
    const found = new Set<string>();
    const ask = (manifest: object, names: Iterable<string>, blanket: boolean): void => {
      // Node.js remembers a package.json that it read.
      const name = `lib${found.size}-${Math.random()}`;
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
        if (!blanket || (isShipped(file, shipped) && !file.startsWith('dist/'))) found.add(file);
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
            one.startsWith('./*'),
          );
    if (main !== null || !exported) ask(main === null ? {} : { main }, [''], false);
    return new Set([...found].flatMap((file) => [file, ...built.filter((source) => toCompiled(source) === file)]));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('dead lists the files of a package that nobody can ask for, and no other', async () => {
  await fc.assert(
    fc.asyncProperty(packages, async (one) => {
      const { folder, files, exported, main, shipped } = one;
      const inFolder = (file: string): string => (folder ? `${folder}/${file}` : file);
      const manifest = {
        name: 'lib',
        ...(exported && { exports: exported }),
        ...(main !== null && { main }),
        ...(shipped && { files: shipped }),
      };
      const text = Object.fromEntries(files.map((file, at) => [inFolder(file), `export const value${at} = ${at};\n`]));
      await withProject({ ...text, [inFolder('package.json')]: JSON.stringify(manifest) }, (db) => {
        // A list of files that names one says that it is meant for others.
        const named = shipped?.filter((place) => ENDING.test(place)) ?? [];
        const open = [...reachable(one), ...named];
        const stems = new Set(open.map(stem));
        const { openPackages, ...found } = dead(db);
        const reported = new Set(found.files.map(({ file }) => file));
        // The manifest can name `src/one.js` where `one.js` is meant, or a folder with an `index.js`.
        const listed = new Set([...reported, ...found.mentionedFiles.map(({ file }) => file)]);
        expect(new Set(found.mentionedFiles.map(({ mention }) => mention.file)).size).toBeLessThanOrEqual(1);
        for (const file of files) {
          if (open.includes(file)) expect(reported).not.toContain(inFolder(file));
          // `index.mjs` beside a used `index.js` may be the same for `import`, so it is not worth a report.
          if (!stems.has(stem(file))) expect(listed).toContain(inFolder(file));
        }
        // Without `exports`, Node.js gives anybody any file, so whoever deletes one has to know.
        const loadable =
          shipped && !exported && files.some((file) => listed.has(inFolder(file)) && isShipped(file, shipped));
        expect(openPackages).toEqual(loadable ? ['lib'] : []);
      });
    }),
    { numRuns: RUNS },
  );
});
