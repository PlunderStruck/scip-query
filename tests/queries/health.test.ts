import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { LEAST_COPIED_TOKENS } from '../../src/queries/health/copies.js';
import { COMPLEXITY_LIMITS } from '../../src/queries/health/findings.js';
import { health } from '../../src/queries/health/health.js';
import { compareFunctions, nearCopies } from '../../src/queries/health/similar.js';
import { functionsWhere } from '../../src/storage/function-rows.js';
import { bodies, complexityOf, written } from '../support/bodies.js';
import { checkPrograms } from '../support/check-programs.js';
import { withProject } from '../support/project.js';

test('complexity is what the rules say, and health names every function over the limit', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(bodies, { minLength: 1, maxLength: 12 }), async (all) => {
      const text = all.map((statements, at) => written(`work${at}`, statements)).join('\n\n');
      await withProject({ 'src/work.ts': text }, (db) => {
        const rows = new Map(functionsWhere(db, 'TRUE').map((row) => [row.name, row]));
        const over: string[] = [];
        all.forEach((statements, at) => {
          const { cyclomatic, cognitive } = complexityOf(statements);
          const row = rows.get(`work${at}`)!;
          expect({ cyclomatic: row.cyclomatic, cognitive: row.cognitive }).toEqual({ cyclomatic, cognitive });
          if (cyclomatic > COMPLEXITY_LIMITS.cyclomatic || cognitive > COMPLEXITY_LIMITS.cognitive)
            over.push(`complexity:src/work.ts:work${at}`);
        });
        const report = health(db);
        expect(report.functions).toBe(all.length);
        const named = report.findings.filter(({ rule }) => rule === 'complexity').map(({ id }) => id);
        expect(named.sort()).toEqual(over.sort());
      });
    }),
  );
});

test('a coverage report rates each function by the lines that are its own', async () => {
  const line = fc.constantFrom('ran' as const, 'missed' as const, 'not measured' as const);
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.record({ outer: bodies, inner: bodies }), { minLength: 1, maxLength: 5 }),
      fc.array(line, { minLength: 50, maxLength: 50 }),
      fc.constantFrom('column' as const, 'line' as const),
      fc.constantFrom('absolute' as const, 'relative' as const),
      async (all, states, statementsStartAt, paths) => {
        const functions: { name: string; cyclomatic: number; lines: boolean[] }[] = [];
        const statementMap: Record<string, { start: { line: number; column: number } }> = {};
        const s: Record<string, number> = {};
        const text: string[] = [];
        const measure = (own: (typeof functions)[number], code: string): void => {
          text.push(code);
          const state = states[text.length % states.length]!;
          if (state === 'not measured') return;
          const id = String(Object.keys(s).length);
          const column = statementsStartAt === 'line' ? 0 : code.length - code.trimStart().length;
          statementMap[id] = { start: { line: text.length, column } };
          s[id] = state === 'ran' ? 3 : 0;
          own.lines.push(state === 'ran');
        };
        all.forEach(({ outer, inner }, at) => {
          const own = { name: `outer${at}`, cyclomatic: complexityOf(outer).cyclomatic, lines: [] };
          const nested = { name: `outer${at}.inner${at}`, cyclomatic: complexityOf(inner).cyclomatic, lines: [] };
          functions.push(own, nested);
          const [head, ...rest] = written(own.name, outer).split('\n');
          measure(own, head!);
          // A tool that measures whole lines counts the first line of an inner function as code around it.
          const [innerHead, ...innerRest] = written(`inner${at}`, inner).replace('export ', '').split('\n');
          measure(statementsStartAt === 'line' ? own : nested, `  ${innerHead}`);
          for (const code of innerRest) measure(nested, `  ${code}`);
          for (const code of rest) measure(own, code);
        });
        await withProject(
          { 'src/work.ts': text.join('\n'), 'src/other.ts': 'export const f = () => 1;' },
          (db, project) => {
            const path = paths === 'absolute' ? join(project.root, 'src', 'work.ts') : 'src/work.ts';
            project.write({ 'coverage/coverage-final.json': JSON.stringify({ [path]: { path, statementMap, s } }) });
            const rate = () => health(db, { coverage: 'coverage/coverage-final.json' });
            const measured = functions.filter(({ lines }) => lines.length > 0);
            const risky = measured.flatMap(({ name, cyclomatic, lines }) => {
              const missed = lines.filter((ran) => !ran).length;
              return (cyclomatic ** 2 * missed ** 3) / lines.length ** 3 + cyclomatic >= 30
                ? [`crap:src/work.ts:${name}`]
                : [];
            });
            const report = rate();
            expect(report.coverage).toEqual({
              measuredFunctions: measured.length,
              outdated: [],
              unmeasured: ['src/other.ts'],
            });
            const named = report.findings.filter(({ rule }) => rule === 'crap').map(({ id }) => id);
            expect(named.sort()).toEqual(risky.sort());

            const later = Date.now() / 1000 + 60;
            utimesSync(join(project.root, 'src/work.ts'), later, later);
            expect(rate().coverage).toEqual({
              measuredFunctions: 0,
              outdated: ['src/work.ts'],
              unmeasured: ['src/other.ts'],
            });
          },
        );
      },
    ),
  );
});

test('a copy is found whatever its names, layout and comments, and different code is not called the same', async () => {
  const long = bodies.filter((statements) => written('one', statements).length > 400);
  await fc.assert(
    fc.asyncProperty(fc.array(long, { minLength: 2, maxLength: 4 }), async (all) => {
      const files = Object.fromEntries(
        all.flatMap((statements, at) => [
          [`src/first${at}.ts`, written(`first${at}`, statements)],
          [
            `src/data/second${at}.ts`,
            written(`second${at}`, statements, { input: 'given', total: 'sum' }, { indent: '\t', comments: true }),
          ],
        ]),
      );
      await withProject(files, (db) => {
        const groups = nearCopies(db).map(({ first, copies }) => [first.name, ...copies.map(({ row }) => row.name)]);
        const repeated = health(db).findings.filter(({ rule }) => rule === 'duplication');
        all.forEach((statements, at) => {
          const [first, second] = [`first${at}`, `second${at}`];
          expect(compareFunctions(db, first, second)!.alike).toBe(1);
          const [row] = functionsWhere(db, 'f.name = ?', first);
          if (row!.tokens < LEAST_COPIED_TOKENS) return;
          expect(groups.some((group) => group.includes(first) && group.includes(second))).toBe(true);
          const names = repeated.map(({ sites }) => sites.map(({ name }) => name));
          expect(names.some((sites) => sites.includes(first) && sites.includes(second))).toBe(true);

          all.forEach((others, other) => {
            const alike = compareFunctions(db, first, `second${other}`)!.alike!;
            const isSame = written('one', statements) === written('one', others);
            expect(alike === 1).toBe(isSame);
          });
        });
      });
    }),
  );
});

test('health finds the circles, broken imports and unfinished functions of a program, and nothing else', async () => {
  await checkPrograms(async ({ db, project, files, units, calls }) => {
    const count = (rule: string) => health(db).findings.filter((finding) => finding.rule === rule).length;
    expect(count('broken-dependency')).toBe(0);
    expect(count('unfinished')).toBe(0);
    expect(count('complexity')).toBe(0);
    const [unit] = units;
    const lines = files[unit!.file]!.split('\n');
    lines.splice(unit!.nameLine + 1, 0, "  throw new Error('Not implemented');");
    project.write({
      [unit!.file]: lines.join('\n'),
      'src/lost.ts': "import { gone } from './nowhere';\nimport './also-nowhere';\ngone();\n",
    });
    await project.index();
    const now = project.open();
    try {
      const { findings } = health(now);
      const ids = findings.map(({ id }) => id).filter((id) => !id.startsWith('dependency-cycle'));
      // It is only unfinished when that is all it does.
      expect(ids).toHaveLength(calls.some(({ from }) => from === unit) ? 2 : 3);
      expect(ids).toEqual(
        expect.arrayContaining([
          'broken-dependency:src/lost.ts:./also-nowhere',
          'broken-dependency:src/lost.ts:./nowhere',
        ]),
      );
    } finally {
      now.close();
    }
  });
});
