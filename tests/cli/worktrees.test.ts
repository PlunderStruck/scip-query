import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { runCli } from '../support/cli.js';
import { programs } from '../support/program.js';
import { TestProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

const OWNER = '.scip-query-cache-owner.json';

/** What becomes of a worktree and of the folder with its index. */
const fates = fc.array(
  fc.record({
    isDeleted: fc.boolean(),
    /** Somebody put a file of their own there, or the note is gone or spoiled that says whose index it is. */
    cache: fc.constantFrom('as it was', 'as it was', 'with another file', 'without its note', 'with half a note'),
  }),
  { minLength: 1, maxLength: 3 },
);

test('each worktree has an index of its own, which goes with it and never with anything else', async () => {
  await fc.assert(
    fc.asyncProperty(programs, fates, async ({ files }, worktrees) => {
      const project = new TestProject(files);
      const caches = join(project.home, 'caches');
      const run = (root: string, ...argv: string[]) =>
        runCli({ ...project, root }, argv, { SCIP_QUERY_CACHE_DIR: '', XDG_CACHE_HOME: caches });
      const folders = (): string[] => readdirSync(join(caches, 'scip-query/projects')).sort();
      const add = (name: string): string => {
        const place = join(project.home, name);
        project.git('worktree', 'add', '-q', '--detach', place);
        return realpathSync(place);
      };
      const cacheOf = (root: string): string =>
        folders().find((name) => {
          const note = join(caches, 'scip-query/projects', name, OWNER);
          return existsSync(note) && readFileSync(note, 'utf8').includes(JSON.stringify(root));
        })!;
      try {
        project.commitAll();
        const [file] = Object.keys(files);
        const whole = await run(project.root, 'map');
        const made: { root: string; cache: string }[] = [];
        for (const at of worktrees.keys()) {
          const root = add(`tree${at}`);
          expect(await run(root, 'map')).toEqual(whole);
          made.push({ root, cache: cacheOf(root) });
        }
        const { root: edited } = made[0]!;
        appendFileSync(join(edited, file!), '\nexport function onlyThere() {}\n');
        expect((await run(edited, 'code', 'onlyThere')).out).toContain('onlyThere() {}');
        expect((await run(project.root, 'code', 'onlyThere')).code).not.toBe(0);

        const before = folders();
        const gone = worktrees.flatMap(({ isDeleted, cache }, at) => {
          const one = made[at]!;
          const folder = join(caches, 'scip-query/projects', one.cache);
          if (cache === 'with another file') writeFileSync(join(folder, 'notes.txt'), 'mine');
          if (cache === 'without its note') rmSync(join(folder, OWNER));
          if (cache === 'with half a note') writeFileSync(join(folder, OWNER), '{ "schemaVersion": 1');
          if (isDeleted) rmSync(one.root, { recursive: true });
          return isDeleted && cache === 'as it was' ? [one.cache] : [];
        });
        // Asking again removes nothing, for that would cost every command something. The next new index does.
        await run(project.root, 'map');
        expect(folders()).toEqual(before);
        const last = add('last');
        expect(await run(last, 'map')).toEqual(whole);
        expect(folders()).toEqual([...before.filter((name) => !gone.includes(name)), cacheOf(last)].sort());
        expect(existsSync(join(project.root, file!))).toBe(true);
      } finally {
        await project.delete();
      }
    }),
    { numRuns: Math.ceil(RUNS / 6) },
  );
});
