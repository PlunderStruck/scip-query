import fc from 'fast-check';
import { expect, test } from 'vitest';
import type { HealthReport } from '../../src/queries/health/health.js';
import type { CliJsonResult } from '../../src/runtime/command-kit/json-output.js';
import { RUNS } from '../support/runs.js';
import { runCli } from '../support/cli.js';
import { programs } from '../support/program.js';
import { TestProject } from '../support/project.js';

/** Something to find in any project: a circle, an import of nothing, a function written twice and one too complex. */
const branches = Array.from({ length: 12 }, (_, at) => `  if (x === ${at}) return ${at * 3};`).join('\n');
const WITH_FINDINGS = {
  'src/circle-a.ts': "import { b } from './circle-b.js';\nexport const a = (): number => b() + 1;\na();\n",
  'src/circle-b.ts': "import { a } from './circle-a.js';\nexport const b = (): number => a() - 1;\nb();\n",
  'src/broken.ts': "import { gone } from './gone.js';\ngone();\n",
  'src/complex.ts': `export function first(x: number): number {\n${branches}\n  return 0;\n}\n`,
  'src/copy.ts': `export function second(x: number): number {\n${branches}\n  return 0;\n}\n`,
};

test('a suppression accepts its finding, and only until one of the files changes', async () => {
  await fc.assert(
    fc.asyncProperty(
      programs,
      fc.array(fc.nat(99), { minLength: 1, maxLength: 4 }),
      fc.nat(99),
      async (program, picks, edited) => {
        const project = new TestProject({ ...program.files, ...WITH_FINDINGS });
        const health = async (): Promise<HealthReport> =>
          (JSON.parse((await runCli(project, ['health', '--json'])).out) as CliJsonResult).result as HealthReport;
        try {
          const before = await health();
          const chosen = new Map(
            picks
              .map((pick) => before.findings[pick % before.findings.length]!)
              .map((finding) => [finding.id, finding]),
          );
          for (const id of chosen.keys()) {
            const words = ['suppress', '--reason', 'It is meant to be so.', '--', id];
            const first = await runCli(project, words);
            expect(first.code, first.err).toBe(0);
            expect((await runCli(project, words)).out).toContain('Already in');
          }

          const accepted = await health();
          expect(accepted.findings).toEqual(before.findings);
          expect(accepted.suppressions.map(({ id, outcome }) => [id, outcome]).sort()).toEqual(
            [...chosen.keys()].map((id) => [id, 'accepted']).sort(),
          );
          expect(accepted.blocking).toEqual(before.blocking.filter((id) => !chosen.has(id)));
          const text = (await runCli(project, ['health', '--full'])).out;
          for (const { summary, sites } of chosen.values())
            if (sites.length === 1) expect(text).not.toContain(`${sites[0]!.file}:${sites[0]!.line}  ${summary}`);

          const files = [...new Set([...chosen.values()].flatMap(({ sites }) => sites.map(({ file }) => file)))];
          const file = files[edited % files.length]!;
          project.write({ [file]: `${project.files()[file]}// Later.\n` });
          const after = await health();
          expect(after.suppressions.map(({ id, outcome }) => [id, outcome]).sort()).toEqual(
            [...chosen.values()]
              .map(({ id, sites }) => [id, sites.some((site) => site.file === file) ? 'outdated' : 'accepted'])
              .sort(),
          );
          const again = await runCli(project, ['suppress', '--reason', 'Still.', '--', [...chosen.keys()][0]!]);
          expect(again.code).toBe(1);
          const [, revision] = /--replace ([0-9a-f]{64})/.exec(again.err)!;
          const replaced = await runCli(project, [
            'suppress',
            '--reason',
            'Still.',
            '--replace',
            revision!,
            '--',
            [...chosen.keys()][0]!,
          ]);
          expect(replaced.code, replaced.err).toBe(0);
          const { result } = JSON.parse((await runCli(project, ['doctor', '--json'])).out) as CliJsonResult;
          expect(result).toMatchObject({ ok: true, problems: [] });
        } finally {
          await project.delete();
        }
      },
    ),
    { numRuns: Math.ceil(RUNS / 4) },
  );
});
