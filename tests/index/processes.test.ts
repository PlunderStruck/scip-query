import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import Database from 'better-sqlite3';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { type Outcome, runCli, startCli } from '../support/cli.js';
import { contentsOf } from '../support/index-contents.js';
import { type Files, TestProject } from '../support/project.js';

/** A project in which it is plain who calls `sound`: the callers there are, each once, on its second line. */
const withCallers = (callers: readonly number[]): Files => ({
  ...Object.fromEntries(
    Array.from({ length: 60 }, (_, at) => [`src/rest${at}.ts`, `export const rest${at} = ${at};\n`]),
  ),
  'src/sound.ts': 'export function sound(): number {\n  return 1;\n}\n',
  ...Object.fromEntries(
    callers.map((at) => [
      `src/caller${at}.ts`,
      `import { sound } from './sound.js';\nexport const said${at} = sound();\n`,
    ]),
  ),
});

const someCallers = fc.uniqueArray(fc.nat(30), { minLength: 1, maxLength: 12, size: 'max' });

const callsIn = ({ out }: Outcome): string[] =>
  (JSON.parse(out) as { result: { references: Array<{ relativePath: string; use: string }> } }).result.references
    .filter(({ use }) => use === 'call')
    .map(({ relativePath }) => relativePath)
    .sort();

const callersOf = (callers: readonly number[]): string[] => callers.map((at) => `src/caller${at}.ts`).sort();

async function sameAsNew(project: TestProject): Promise<void> {
  const fresh = join(project.root, '../fresh/index.db');
  await project.index({ force: true, database: fresh });
  expect(contentsOf(project.database)).toEqual(contentsOf(fresh));
}

test('processes killed at any moment leave an index that is whole, and the next one picks up from there', async () => {
  const attempts = fc.array(fc.record({ callers: someCallers, force: fc.boolean(), after: fc.nat(260) }), {
    minLength: 1,
    maxLength: 6,
    size: 'max',
  });
  await fc.assert(
    fc.asyncProperty(attempts, async (plan) => {
      const project = new TestProject(withCallers([1]));
      try {
        for (const { callers, force, after } of plan) {
          const config = { 'tsconfig.json': project.files()['tsconfig.json']!, 'package.json': '{"name":"example"}' };
          project.become({ ...config, ...withCallers(callers) });
          const { child, done } = startCli(project, force ? ['doctor', '--rebuild'] : ['map']);
          await wait(after);
          child.kill('SIGKILL');
          await done;
          if (existsSync(project.database)) contentsOf(project.database);
        }
        const asked = await runCli(project, ['refs', 'sound', '--json']);
        expect(asked).toMatchObject({ code: 0 });
        expect(callsIn(asked)).toEqual(callersOf(plan.at(-1)!.callers));
        await sameAsNew(project);
        // What a killed process left behind goes with the next change.
        project.write(withCallers([99]));
        expect(callsIn(await runCli(project, ['refs', 'sound', '--json']))).toContain('src/caller99.ts');
        expect(readdirSync(project.cache).filter((name) => /^reindex-|journal/.test(name))).toEqual([]);
      } finally {
        await project.delete();
      }
    }),
  );
});

test('any number of processes may ask and index at the same time, and all of them are right', async () => {
  const asked = fc.constantFrom(['refs', 'sound', '--json'], ['map'], ['doctor', '--rebuild'], ['health', '--json']);
  const rounds = fc.array(
    fc.record({
      callers: someCallers,
      processes: fc.array(fc.record({ args: asked, after: fc.nat(120) }), { minLength: 2, maxLength: 6, size: 'max' }),
    }),
    { minLength: 1, maxLength: 3 },
  );
  await fc.assert(
    fc.asyncProperty(rounds, async (plan) => {
      const project = new TestProject(withCallers([1]));
      try {
        for (const { callers, processes } of plan) {
          const config = { 'tsconfig.json': project.files()['tsconfig.json']!, 'package.json': '{"name":"example"}' };
          project.become({ ...config, ...withCallers(callers) });
          await Promise.all(
            processes.map(async ({ args, after }) => {
              await wait(after);
              const answer = await runCli(project, args);
              expect(answer, `${args.join(' ')}: ${answer.out}${answer.err}`).toMatchObject({ code: 0 });
              if (args[0] === 'refs') expect(callsIn(answer)).toEqual(callersOf(callers));
            }),
          );
          await sameAsNew(project);
        }
      } finally {
        await project.delete();
      }
    }),
  );
});

test('a project somebody is editing gives an answer all the same, and the right one once they stop', async () => {
  const COMMANDS = [
    ['refs', 'sound'],
    ['map'],
    ['map', 'src/caller1.ts'],
    ['trace', 'sound'],
    ['code', 'sound'],
    ['health'],
    ['dead'],
    ['similar'],
    ['doctor', '--rebuild'],
  ];
  // Longer and shorter files, so that places known a moment ago are no longer there.
  const texts = fc.array(fc.tuple(fc.nat(6), fc.nat(40)), { minLength: 5, maxLength: 40, size: 'max' });
  const plans = fc.record({ texts, asked: fc.array(fc.constantFrom(...COMMANDS), { minLength: 1, maxLength: 5 }) });
  await fc.assert(
    fc.asyncProperty(plans, async ({ texts, asked }) => {
      const project = new TestProject(withCallers([1, 2, 3, 4, 5, 6]));
      try {
        let asking = true;
        const answers = Promise.all(asked.map((args) => runCli(project, args))).finally(() => (asking = false));
        while (asking)
          for (const [caller, lines] of texts) {
            const padding = '// …\n'.repeat(lines);
            const text = `import { sound } from './sound.js';\n${padding}export const said${caller} = sound();\n`;
            project.write({ [`src/caller${caller}.ts`]: text });
            await wait(1);
          }
        for (const { code, out, err } of await answers) {
          expect({ code, err }).toEqual({ code: 0, err: expect.not.stringMatching(/error/i) as string });
          expect(out).not.toMatch(/undefined|NaN/);
        }
        await project.index();
        await sameAsNew(project);
      } finally {
        await project.delete();
      }
    }),
  );
});

test('whoever is reading keeps seeing the index as it was, and whoever comes later the new one', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.tuple(someCallers, fc.boolean()), { minLength: 1, maxLength: 4 }), async (plan) => {
      const project = new TestProject(withCallers([1]));
      const paths = 'SELECT relative_path FROM documents ORDER BY id';
      const readers: Array<{ db: Database.Database; sees: unknown }> = [];
      try {
        await project.index();
        for (const [callers, force] of plan) {
          const db = new Database(project.database, { readonly: true });
          db.exec('BEGIN');
          readers.push({ db, sees: db.prepare(paths).all() });
          project.become({ 'tsconfig.json': '{}', 'package.json': '{"name":"example"}', ...withCallers(callers) });
          await project.index({ force });
          for (const { db: reader, sees } of readers) expect(reader.prepare(paths).all()).toEqual(sees);
          expect(contentsOf(project.database).documents).toHaveProperty([`src/caller${callers[0]}.ts`]);
        }
        for (const { db } of readers.splice(0)) db.close();
        await sameAsNew(project);
      } finally {
        for (const { db } of readers) db.close();
        await project.delete();
      }
    }),
  );
});
