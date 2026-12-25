import fc from 'fast-check';
import { expect, test } from 'vitest';
import { health } from '../../src/queries/health/health.js';
import { review } from '../../src/queries/health/review.js';
import { fileMap } from '../../src/queries/map/file-map.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { checkProgramsWith, type IndexedProgram } from '../support/check-programs.js';
import { RUNS } from '../support/runs.js';
import { withProject } from '../support/project.js';
import { isInClass, type Unit } from '../support/program.js';

type Edit = 'comment' | 'statement' | 'tangle';

const TANGLE = Array.from({ length: 11 }, (_, at) => `if (Date.now() > ${at}) void ${at};`);
const LINES: Record<Edit, readonly string[]> = {
  comment: ['// nothing changes'],
  statement: ['void 0;'],
  tangle: TANGLE,
};

test('review names the tests that use what changed, but for those that changed too', async () => {
  const states = fc.uniqueArray(fc.constantFrom('same', 'edited', 'new'), { minLength: 1 });
  const text = "import { total } from './total';\ntotal();\n";
  await fc.assert(
    fc.asyncProperty(states, async (all) => {
      const fileOf = (state: string): string => `src/${state}.test.ts`;
      const before = all.filter((state) => state !== 'new').map((state) => [fileOf(state), text]);
      await withProject(
        { 'src/total.ts': 'export const total = () => 1;\n', ...Object.fromEntries(before) },
        (db) =>
          expect(review(db).affected.map(({ file }) => file)).toEqual(all.includes('same') ? [fileOf('same')] : []),
        (project) => {
          project.commitAll();
          project.write({
            'src/total.ts': 'export const total = () => 2;\n',
            ...Object.fromEntries(
              all.filter((state) => state !== 'same').map((state) => [fileOf(state), `${text}// new\n`]),
            ),
          });
        },
      );
    }),
    { numRuns: 7 },
  );
});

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

test('review names every function whose code changed and who uses it, and complains only about those that got worse', async () => {
  await checkEdits((db, { imports, calls }, edits) => {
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
    const users = new Map<string, Set<string>>();
    const use = (file: string, { name, kind }: Unit): unknown =>
      touched.has(file) ||
      (users.get(file) ?? users.set(file, new Set()).get(file)!).add(
        isInClass({ kind }) ? `${name[0]!.toUpperCase()}${name.slice(1)}Box.${name}` : name,
      );
    const isChanged = (unit: Unit | null): unit is Unit =>
      unit !== null && (edits.get(unit) ?? 'comment') !== 'comment';
    for (const { to, file } of calls) if (isChanged(to)) use(file, to);
    // What imports a class names none of its methods.
    for (const { unit, file } of imports) if (isChanged(unit) && !isInClass(unit)) use(file, unit);
    // A function `render()` and a constant `render` are two rows with one name.
    const names = (uses: readonly string[]): string[] =>
      [...new Set(uses.map((name) => name.replace('()', '')))].sort();
    expect(report.affected.map(({ file, uses }) => [file, names(uses)])).toEqual(
      [...users]
        .map(([file, uses]) => [file, [...uses].sort()] as const)
        .sort(([one], [other]) => (one < other ? -1 : 1)),
    );
    expect(report.affected.flatMap(({ mayUse }) => mayUse)).toEqual([]);
  });
});

test('files that commits keep changing together are named, unless the code connects them', async () => {
  const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'];
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.uniqueArray(fc.constantFrom(...FILES), { minLength: 1 }), { minLength: 20, maxLength: 26 }),
      fc.boolean(),
      async (edits, isConnected) => {
        const textOf = (file: string, value: number): string =>
          (isConnected && file === 'src/a.ts' ? "import './b';\n" : '') + `export const value = ${value};\n`;
        // The first commit also holds package.json and tsconfig.json.
        const commits = [[...FILES, 'package.json', 'tsconfig.json'], ...edits];
        const together = (one: string, other: string): string[][] =>
          commits.filter((commit) => commit.includes(one) && commit.includes(other));
        const changes = (file: string): number => commits.filter((commit) => commit.includes(file)).length;
        await withProject(
          Object.fromEntries(FILES.map((file) => [file, textOf(file, 0)])),
          (db) => {
            for (const file of FILES) {
              const { history } = fileMap(db, file);
              expect([history!.changes, history!.fixChanges]).toEqual([changes(file), 0]);
              expect(history!.partners.map((one) => `${one.file} ${one.together}`).sort()).toEqual(
                FILES.filter((other) => other !== file && together(file, other).length > 1).map(
                  (other) => `${other} ${together(file, other).length}`,
                ),
              );
            }
            const wanted = FILES.flatMap((one, at) =>
              FILES.slice(at + 1).flatMap((other) => {
                const shared = together(one, other);
                const weight = shared.reduce((sum, commit) => sum + 1 / (commit.length - 1), 0);
                const isMost = shared.length >= 0.6 * Math.min(changes(one), changes(other));
                const isKnown = isConnected && `${one} ${other}` === 'src/a.ts src/b.ts';
                return shared.length >= 4 && weight >= 1 && isMost && !isKnown
                  ? [`${one} ${other} ${shared.length}`]
                  : [];
              }),
            );
            const report = health(db);
            expect(report.commits).toBe(commits.length);
            expect(report.hiddenCouplings.map((pair) => [...pair.files, pair.together].join(' ')).sort()).toEqual(
              wanted,
            );
          },
          (project) => {
            project.commitAll();
            edits.forEach((commit, at) => {
              project.write(Object.fromEntries(commit.map((file) => [file, textOf(file, at + 1)])));
              project.git('commit', '-qam', `change ${at}`);
            });
          },
        );
      },
    ),
    { numRuns: Math.min(RUNS, 100) },
  );
});
