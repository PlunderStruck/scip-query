import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { dead } from '../../src/queries/cleanup/dead.js';
import { removalEdits } from '../../src/runtime/cleanup/removal-edits.js';
import { loadingPrograms, START } from '../support/loading-program.js';
import { type TestProject, withProject } from '../support/project.js';

/** Every line some files print. Which of two modules comes first depends on who imports what, and may change. */
async function run({ root }: TestProject, files: readonly string[]): Promise<Set<string>> {
  const programs = files.map((file) => join(root, file)).filter((path) => existsSync(path));
  const outputs = await Promise.all(programs.map((path) => promisify(execFile)(process.execPath, [path])));
  return new Set(outputs.flatMap(({ stdout }) => stdout.split('\n')));
}

test('a program does the same without all that dead names', async () => {
  await fc.assert(
    fc.asyncProperty(loadingPrograms, ({ files, alone, idle, spare }) =>
      withProject(files, async (db, project) => {
        const found = dead(db);
        const goneFiles = new Set(found.files.map(({ file }) => file));
        expect([...goneFiles]).toEqual(expect.arrayContaining([...idle]));
        const gone = found.declarations.map(({ file, name }) => `${file} ${name.replace(/\W+$/, '')}`);
        for (const { file, name } of spare) if (!goneFiles.has(file)) expect(gone).toContain(`${file} ${name}`);

        const programs = [START, ...alone.filter((file) => !goneFiles.has(file))];
        const before = await run(project, programs);
        for (const [file, text] of removalEdits(db, found))
          if (text === null) project.remove(file);
          else project.write({ [file]: text });
        expect(await run(project, programs)).toEqual(before);
      }),
    ),
  );
});
