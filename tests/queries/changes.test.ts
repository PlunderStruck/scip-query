import fc from 'fast-check';
import { expect, test } from 'vitest';
import { coChange } from '../../src/queries/cleanup/co-change.js';
import { diffImpact } from '../../src/queries/impact/diff-impact.js';
import { review } from '../../src/queries/health/review.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { checkProgramsWith, type IndexedProgram } from '../support/check-programs.js';
import { RUNS } from '../support/runs.js';
import { withProject } from '../support/project.js';
import type { Unit } from '../support/program.js';

type Edit = 'comment' | 'statement' | 'tangle';

const TANGLE = Array.from({ length: 11 }, (_, at) => `if (Date.now() > ${at}) void ${at};`);
const LINES: Record<Edit, readonly string[]> = {
  comment: ['// nothing changes'],
  statement: ['void 0;'],
  tangle: TANGLE,
};

/** Edits some units of a committed program and gives the changed project to look at. */
async function checkEdits(
  check: (db: ScipDatabase, program: IndexedProgram, edits: ReadonlyMap<Unit, Edit>) => void,
): Promise<void> {
  const choices = fc.array(fc.constantFrom<Edit | null>('comment', 'statement', 'tangle', null, null), {
    minLength: 1,
    maxLength: 30,
  });
  await checkProgramsWith(choices, async (program, chosen) => {
    const { project, units, files } = program;
    project.commitAll();
    const edits = new Map<Unit, Edit>();
    const changed = new Map(Object.entries(files).map(([file, text]) => [file, text.split('\n')]));
    // From the bottom up, so that the lines above stay where they are.
    [...units].reverse().forEach((unit, at) => {
      const edit = chosen[at % chosen.length];
      if (!edit) return;
      edits.set(unit, edit);
      changed.get(unit.file)!.splice(unit.nameLine + 1, 0, ...LINES[edit]);
    });
    project.write(Object.fromEntries([...changed].map(([file, lines]) => [file, lines.join('\n')])));
    await project.index();
    const db = project.open();
    try {
      check(db, program, edits);
    } finally {
      db.close();
    }
  });
}

const filesOf = (edits: ReadonlyMap<Unit, Edit>): string[] =>
  [...new Set([...edits.keys()].map(({ file }) => file))].sort();
const placeOf = ({ file, name }: { file: string; name: string }): string => `${file} ${name.replace(/^.*\./, '')}`;

test('review names every function whose code changed, and complains only about those that got worse', async () => {
  await checkEdits((db, { imports }, edits) => {
    const report = review(db);
    expect(report.files).toEqual(filesOf(edits));
    const changed = [...edits].filter(([, edit]) => edit !== 'comment').map(([unit]) => placeOf(unit));
    expect(report.functions.every(({ change }) => change === 'changed')).toBe(true);
    expect(report.functions.map(({ after }) => placeOf(after!)).sort()).toEqual(changed.sort());

    const tangled = [...edits].filter(([, edit]) => edit === 'tangle').map(([unit]) => placeOf(unit));
    const complex = report.findings.filter(({ rule }) => rule === 'complexity');
    expect(complex.map(({ sites }) => placeOf({ file: sites[0]!.file, name: sites[0]!.name! })).sort()).toEqual(
      tangled.sort(),
    );
    expect(complex.every(({ change }) => change === 'new')).toBe(true);
    expect([...report.blocking].sort()).toEqual(complex.map(({ id }) => id).sort());

    const touched = new Set(filesOf(edits));
    const importers = imports
      .filter(({ file, target }) => touched.has(target) && !touched.has(file))
      .map(({ file }) => file);
    expect(report.importers).toEqual([...new Set(importers)].sort());
  });
});

test('diff-impact names every edited declaration and every other file that uses one', async () => {
  await checkEdits((db, { calls, imports, unitOf }, edits) => {
    const impact = diffImpact(db);
    const touched = new Set(filesOf(edits));
    expect([...impact.changedFiles].sort()).toEqual([...touched].sort());
    const found = impact.changedSymbols.flatMap(({ symbol }) => unitOf(symbol)?.selector ?? []);
    expect(found.sort()).toEqual([...edits.keys()].map(({ selector }) => selector).sort());
    expect(impact.outsideSymbols).toEqual([]);

    const users = [
      ...calls.filter(({ to }) => edits.has(to)).map(({ file }) => file),
      ...imports.filter(({ unit }) => unit && edits.has(unit)).map(({ file }) => file),
    ].filter((file) => !touched.has(file));
    expect(impact.affectedConsumers.map(({ file }) => file).sort()).toEqual([...new Set(users)].sort());
  });
});

test('co-change lists the files that commits keep changing together', async () => {
  const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'];
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.uniqueArray(fc.constantFrom(...FILES), { minLength: 1 }), { minLength: 4, maxLength: 12 }),
      async (edits) => {
        // The first commit also holds package.json and tsconfig.json.
        const commits = [[...FILES, 'package.json', 'tsconfig.json'], ...edits];
        const together = (one: string, other: string): string[][] =>
          commits.filter((commit) => commit.includes(one) && commit.includes(other));
        const changes = (file: string): number => commits.filter((commit) => commit.includes(file)).length;
        await withProject(
          Object.fromEntries(FILES.map((file) => [file, 'export const value = 0;\n'])),
          (db) => {
            for (const file of FILES) {
              const partners = FILES.filter((other) => other !== file && together(file, other).length > 1);
              const found = coChange(db, file);
              expect(found.commits).toBe(changes(file));
              const first = coChange(db, file, { limit: 1 });
              expect([first.pairs, first.omitted]).toEqual([
                found.pairs.slice(0, 1),
                Math.max(0, found.pairs.length - 1),
              ]);
              expect(found.pairs.map((pair) => [...pair.files, pair.together].join(' ')).sort()).toEqual(
                partners.map((other) => [...[file, other].sort(), together(file, other).length].join(' ')).sort(),
              );
            }
            const wanted = FILES.flatMap((one, at) =>
              FILES.slice(at + 1).flatMap((other) => {
                const shared = together(one, other);
                const weight = shared.reduce((sum, commit) => sum + 1 / (commit.length - 1), 0);
                const isMost = shared.length >= 0.6 * Math.min(changes(one), changes(other));
                return shared.length >= 4 && weight >= 1 && isMost ? [`${one} ${other}`] : [];
              }),
            );
            expect(
              coChange(db)
                .pairs.map(({ files }) => files.join(' '))
                .sort(),
            ).toEqual(wanted);
          },
          (project) => {
            project.commitAll();
            edits.forEach((commit, at) => {
              project.write(Object.fromEntries(commit.map((file) => [file, `export const value = ${at + 1};\n`])));
              project.git('commit', '-qam', `change ${at}`);
            });
          },
        );
      },
    ),
    { numRuns: Math.min(RUNS, 100) },
  );
});
