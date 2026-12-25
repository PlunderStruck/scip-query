import { mkdirSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { dead } from '../../src/queries/cleanup/dead.js';
import { health } from '../../src/queries/health/health.js';
import { map } from '../../src/queries/map/map.js';
import { checkWithTools } from '../../src/runtime/cleanup/project-checkers.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { projectImports } from '../../src/storage/file-imports.js';
import { indexedDocumentPaths } from '../../src/storage/scip-documents.js';
import { programs } from '../support/program.js';
import { type Files, TestProject, withProject } from '../support/project.js';

const linkTo = (file: string): string => posix.join(posix.dirname(file), `also_${posix.basename(file)}`);

/** The same program, in which some imports name a link instead of the file it leads to. */
function throughLinks(files: Files, targets: ReadonlySet<string>, isMoved: (at: number) => boolean): Files {
  let at = 0;
  const instead = (file: string, text: string, path: string): string => {
    const place = posix.join(posix.dirname(file), path);
    const target = [...targets].find((one) => one.replace(/\.\w+$/, '') === place.replace(/\.\w+$/, ''));
    return target && isMoved(at++) ? `'${posix.dirname(path)}/also_${posix.basename(path)}'` : text;
  };
  return Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      text.replace(/'(\.\.?\/[^'\n]*)'/g, (whole, path: string) => instead(file, whole, path)),
    ]),
  );
}

const answers = (db: ScipDatabase): unknown => {
  const unused = dead(db);
  const all = [
    indexedDocumentPaths(db),
    projectImports(db),
    map(db),
    { ...unused, mentionedFiles: unused.mentionedFiles.map(({ file }) => file) },
    health(db),
    ...indexedDocumentPaths(db).map((file) => map(db, file)),
  ];
  return JSON.parse(JSON.stringify(all).replaceAll('also_', ''));
};

/** Links that lead out of the project, to nothing, or from files that matter to the index. */
function addStrayLinks({ root }: TestProject): void {
  const outside = dirname(root);
  writeFileSync(join(outside, 'outside.ts'), 'export const inside = 1;\n');
  writeFileSync(join(outside, 'outside.md'), 'Hello.\n');
  const link = (from: string, to: string): void => symlinkSync(join(outside, to), join(root, from));
  link('stray.ts', 'outside.ts');
  link('stray.py', 'outside.ts');
  link('README.md', 'outside.md');
  link('broken.ts', 'nowhere.ts');
  link('broken.json', 'nowhere.json');
}

function record(project: TestProject, known: string): void {
  if (known !== 'no git') project.git('init', '-q');
  if (known === 'in git') project.git('add', '-A');
}

test('source that is a link counts where it really is, and not at all outside of the project', async () => {
  await fc.assert(
    fc.asyncProperty(
      programs,
      fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
      fc.func(fc.boolean()),
      fc.constantFrom('no git', 'new to git', 'in git'),
      async ({ files }, picks, isMoved, known) => {
        const sources = Object.keys(files).filter((file) => /\.[cm]?[jt]sx?$/.test(file));
        const targets = new Set(picks.map((pick) => sources[pick % sources.length]!));
        // Like a link, this keeps a file that nothing uses.
        const names = [...targets].map((file) => `${file}\n`).join('');
        const plain = await withProject({ ...files, 'names.conf': names }, answers, (project) =>
          record(project, known),
        );
        const linked = await withProject(throughLinks(files, targets, isMoved), answers, (project) => {
          for (const file of targets) symlinkSync(posix.basename(file), join(project.root, linkTo(file)));
          addStrayLinks(project);
          record(project, known);
        });
        expect(linked).toEqual(plain);
      },
    ),
  );
});

/** Tells the text behind every path of the folder it runs in, as if each were an error. */
const TELL_ALL = `
const { readdirSync, readFileSync, statSync } = require('node:fs');
const look = (path) => {
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    if (path !== '.git') for (const name of readdirSync(path)) look(path === '.' ? name : path + '/' + name);
  } else console.log(path + ' ' + readFileSync(path, 'utf8'));
};
look('.');
process.exit(1);`;

const teller = {
  label: 'teller',
  binary: process.execPath,
  args: ['-e', TELL_ALL],
  covers: ['.py'],
  readErrors: (output: string) =>
    output
      .trim()
      .split('\n')
      .map((line) => ({ file: line.slice(0, line.indexOf(' ')), message: line.slice(line.indexOf(' ') + 1) })),
};

/** Every path that leads to a file, through links as well. */
const pathsIn = (root: string, folder = ''): string[] =>
  readdirSync(join(root, folder)).flatMap((name) => {
    const path = posix.join(folder, name);
    const found = statSync(join(root, path), { throwIfNoEntry: false });
    return found?.isDirectory() ? pathsIn(root, path) : found ? [path] : [];
  });

const places = fc.constantFrom<string>('a/one.py', 'a/two.py', 'b/three.py', 'b/c/four.py', 'five.py');

test.skipIf(process.platform === 'win32')(
  'what checks an edit sees the project with the edit, through links and beside files that are gone',
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(places, { minLength: 2 }),
        fc.uniqueArray(fc.tuple(fc.constantFrom('x.py', 'b/y.py', 'b/c/z.txt', 'w'), fc.nat()), {
          selector: ([name]) => name,
        }),
        fc.boolean(),
        async ([edited, ...others], links, isInGit) => {
          const files = [edited!, ...others];
          const project = new TestProject({
            ...Object.fromEntries(files.map((file) => [file, 'old'])),
            'gone.py': 'old',
          });
          try {
            const outside = join(dirname(project.root), 'outside');
            mkdirSync(outside);
            writeFileSync(join(outside, 'o.py'), 'old');
            const targets = ['a', 'b', ...files].map((path) => join(project.root, path));
            for (const [name, pick] of links) {
              const target = [...targets, outside, join(outside, 'o.py'), 'nowhere'][pick % (targets.length + 3)]!;
              // A folder that holds the link itself would never end.
              if (dirname(join(project.root, name)).startsWith(target)) continue;
              mkdirSync(dirname(join(project.root, name)), { recursive: true });
              symlinkSync(target, join(project.root, name));
            }
            const place = realpathSync(join(project.root, edited!));
            const paths = pathsIn(project.root).filter((path) => realpathSync(join(project.root, path)) === place);
            if (isInGit) project.commitAll();
            rmSync(join(project.root, 'gone.py'));
            const [seen] = checkWithTools(project.root, new Map([[edited!, 'new']]), [teller]);
            expect(new Set(seen!.errors)).toEqual(new Set(paths.map((path) => `${path}: new`)));
          } finally {
            await project.delete();
          }
        },
      ),
      // A link to a folder with nothing in it but a link that leads nowhere.
      {
        examples: [
          [
            ['a/two.py', 'a/one.py'],
            [
              ['w', 1],
              ['x.py', 0],
              ['b/y.py', 6],
            ],
            false,
          ],
        ],
      },
    );
  },
);
