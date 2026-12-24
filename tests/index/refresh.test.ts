import { join } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { RUNS, SKIP_SHRINKING } from '../support/check-programs.js';
import { type Edit, edited, edits } from '../support/edits.js';
import { contentsOf } from '../support/index-contents.js';
import { programs } from '../support/program.js';
import { type Files, TestProject } from '../support/project.js';
import { typedPrograms } from '../support/typed-program.js';

/**
 * Files that barely know each other, so that most edits concern a small part of
 * the project, and a package that speaks to all of them once somebody imports it.
 */
const BYSTANDERS: Files = {
  ...Object.fromEntries(
    Array.from({ length: 16 }, (_, at) => [
      `src/far/away${at}.ts`,
      at % 4
        ? `import { away${at - 1} } from './away${at - 1}.js';\n\nexport const away${at} = () => away${at - 1}() + 1;\n`
        : `export const away${at} = () => ${at};\n`,
    ]),
  ),
  'src/far/listener.ts': 'export const listener = () => nowhereElse.at.length;\n',
  'node_modules/nowhere/package.json': '{ "name": "nowhere", "version": "1.2.3", "types": "index.d.ts" }',
  'node_modules/nowhere/index.d.ts':
    'export declare const join1: { of: string };\ndeclare global {\n  const nowhereElse: { at: string };\n}\n',
};

const within = (folder: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace(/^src\//, `src/${folder}/`), text]));

test('refreshing after any edits gives the index a new one would be', async () => {
  const rounds = fc.array(fc.array(edits, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 5, size: 'max' });
  await fc.assert(
    fc.asyncProperty(typedPrograms, programs, typedPrograms, rounds, async (typed, plain, spare, plan) => {
      const project = new TestProject({ ...within('typed', typed.files), ...plain.files, ...BYSTANDERS });
      const sources = { original: project.files(), spare: within('typed', spare.files) };
      const fresh = join(project.root, '../fresh/index.db');
      const history: Edit[][] = [];
      try {
        await project.index();
        for (const round of plan) {
          history.push(round);
          const before = project.files();
          project.become(round.reduce<Files>((files, edit) => edited(files, edit, sources), before));
          await project.index();
          await project.index({ force: true, database: fresh });
          expect(contentsOf(project.database), JSON.stringify(history)).toEqual(contentsOf(fresh));
        }
      } finally {
        project.delete();
      }
    }),
    { numRuns: RUNS, endOnFailure: SKIP_SHRINKING },
  );
});
