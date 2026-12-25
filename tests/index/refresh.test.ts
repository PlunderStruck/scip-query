import { join, posix } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { askingPrograms } from '../support/asking-program.js';
import { type Edit, edited, edits } from '../support/edits.js';
import { contentsOf } from '../support/index-contents.js';
import { javascriptPrograms } from '../support/javascript.js';
import { messagePrograms } from '../support/messages.js';
import { programs } from '../support/program.js';
import { type Files, TestProject } from '../support/project.js';
import { FORMS } from '../support/requests.js';
import { RUNS } from '../support/runs.js';
import { SERVERS } from '../support/servers.js';
import { typedPrograms } from '../support/typed-program.js';

/**
 * Files that barely know each other, so that most edits concern a small part of
 * the project, and a package that speaks to all of them once somebody imports it.
 */
const BYSTANDERS: Files = {
  '.gitignore': '*.gen.ts\n',
  ...Object.fromEntries(
    Array.from({ length: 16 }, (_, at) => [
      `src/far/away${at}.ts`,
      at % 4
        ? `import { away${at - 1} } from './away${at - 1}.js';\n\nexport const away${at} = () => away${at - 1}() + 1;\n`
        : `export const away${at} = () => ${at};\n`,
    ]),
  ),
  'src/far/loader.ts':
    'export const typed = (name: string) => import(`../typed/${name}.js`);\nexport const plain = (name: string) => require("../" + name);\n',
  'src/far/listener.ts': 'export const listener = () => nowhereElse.at.length;\n',
  'node_modules/nowhere/package.json': '{ "name": "nowhere", "version": "1.2.3", "types": "index.d.ts" }',
  'node_modules/nowhere/index.d.ts':
    'export declare const join1: { of: string };\ndeclare global {\n  const nowhereElse: { at: string };\n}\n',
};

const within = (folder: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace(/^src\//, `src/${folder}/`), text]));

/** What files in `src/typed` call each other: by where they are, or by a name their package gives them. */
const NAMING = { relative: '', package: 'typed-kit/', own: '#here/' } as const;
const KIT: Files = {
  'src/typed/package.json':
    '{ "name": "typed-kit", "main": "./dist/use0.js", "imports": { "#here/*": "./*", "#first": "./types0.ts" } }',
  'src/typed/asks.ts': "import * as first from '#first';\n\nexport const asks = () => first;\n",
  'src/far/guest.ts': "import * as kit from 'typed-kit';\n\nexport const guest = () => kit;\n",
};

function named(files: Files, naming: keyof typeof NAMING): Files {
  if (naming === 'relative') return files;
  return Object.fromEntries(
    Object.entries(files).map(([path, text]) => [
      path,
      text.replaceAll(/(['"])(\.\.?\/[^'"\n]*)\1/g, (whole, quote: string, target: string) => {
        const place = posix.join(posix.dirname(path), target);
        return place.startsWith('src/typed/')
          ? `${quote}${NAMING[naming]}${place.slice('src/typed/'.length)}${quote}`
          : whole;
      }),
    ]),
  );
}

test('refreshing after any edits gives the index a new one would be', async () => {
  const rounds = fc.array(fc.array(edits, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 5, size: 'max' });
  const typedOrNot = fc.oneof(typedPrograms, javascriptPrograms);
  const namings = fc.constantFrom<keyof typeof NAMING>('relative', 'package', 'own');
  await fc.assert(
    fc.asyncProperty(typedOrNot, programs, typedOrNot, rounds, namings, async (typed, plain, spare, plan, naming) => {
      const start = { ...within('typed', typed.files), ...plain.files, ...BYSTANDERS, ...KIT };
      const project = new TestProject(named(start, naming));
      project.git('init', '-q');
      let files: Files = { ...project.files(), ...start };
      const sources = { original: files, spare: within('typed', spare.files) };
      const fresh = join(project.root, '../fresh/index.db');
      const history: Edit[][] = [];
      try {
        await project.index();
        for (const round of plan) {
          history.push(round);
          files = round.reduce<Files>((now, edit) => edited(now, edit, sources), files);
          project.become(named(files, naming));
          await project.index();
          await project.index({ force: true, database: fresh });
          expect(contentsOf(project.database), JSON.stringify(history)).toEqual(contentsOf(fresh));
        }
      } finally {
        await project.delete();
      }
    }),
  );
});

test('so does a refresh after the texts have changed by which code asks for other code, or where those are', async () => {
  const programs = fc.oneof(askingPrograms(SERVERS, FORMS), messagePrograms).map(({ files }) => files);
  await fc.assert(
    fc.asyncProperty(fc.array(programs, { minLength: 2, maxLength: 3 }), async ([first, ...others]) => {
      const project = new TestProject(first!);
      const { 'tsconfig.json': settings } = project.files();
      const fresh = join(project.root, '../fresh/index.db');
      try {
        await project.index();
        // Only the constants change first, then all else.
        const paths = others.map((files) => ({ ...first, ...pick(files, ['src/paths.ts', 'src/events.ts']) }));
        for (const files of [...paths, ...others]) {
          project.become({ 'tsconfig.json': settings!, ...files });
          await project.index();
          await project.index({ force: true, database: fresh });
          expect(contentsOf(project.database)).toEqual(contentsOf(fresh));
        }
      } finally {
        await project.delete();
      }
    }),
    { numRuns: RUNS },
  );
});

const pick = (files: Files, paths: readonly string[]): Files =>
  Object.fromEntries(Object.entries(files).filter(([path]) => paths.includes(path)));
