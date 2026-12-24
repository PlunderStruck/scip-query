import { expect, test } from 'vitest';
import { cleanupPlan } from '../../src/queries/cleanup/cleanup-plan.js';
import { dead } from '../../src/queries/cleanup/dead.js';
import { removalEdits } from '../../src/runtime/cleanup/removal-edits.js';
import { checkPrograms, type IndexedProgram } from '../support/check-programs.js';
import { complaints } from '../support/compiler.js';
import type { Unit } from '../support/program.js';

function reach<T>(from: Iterable<T>, next: (one: T) => Iterable<T>): Set<T> {
  const found = new Set(from);
  for (const one of found) for (const other of next(one)) found.add(other);
  return found;
}

/** Units that may run when a program starts from the calls of its main file. */
function running({ files, units, calls, imports }: IndexedProgram): Set<Unit> {
  const leadingTo = new Set(imports.map(({ target }) => target));
  const isEntry = (file: string): boolean =>
    !leadingTo.has(file) &&
    !units.some((unit) => unit.file === file && (unit.exported || unit.isDefault)) &&
    !imports.some((one) => one.file === file && one.form.startsWith('reexport'));
  const loadedFiles = reach(Object.keys(files).filter(isEntry), (file) =>
    imports.filter((one) => one.file === file).map(({ target }) => target),
  );
  // Something like `lazy(() => import('./page'))` takes the default export without naming it.
  const lazy = new Set(
    imports.filter(({ file, form }) => form === 'dynamic' && loadedFiles.has(file)).map(({ target }) => target),
  );
  return reach(
    [
      ...calls.filter(({ from }) => from === null).map(({ to }) => to),
      ...units.filter(({ file, isDefault }) => isDefault && lazy.has(file)),
    ],
    (unit) => calls.filter(({ from }) => from === unit).map(({ to }) => to),
  );
}

test('cleanup-plan removes exactly what never runs, and the rest still compiles', async () => {
  await checkPrograms((program) => {
    const { db, project, units, files } = program;
    const live = running(program);
    // Settings that name a file do not run it.
    project.write({ '.scipquery.json': JSON.stringify({ named: Object.keys(files) }) });
    const plan = cleanupPlan(db);
    const goneFiles = new Set(plan.files.map(({ file }) => file));
    const gone = units.filter(
      ({ file, startLine, nameLine }) =>
        goneFiles.has(file) ||
        plan.declarations.some(
          (one) => one.file === file && (one.startLine === startLine || one.startLine === nameLine),
        ),
    );
    expect(gone.map(({ selector }) => selector)).toEqual(
      units.filter((unit) => !live.has(unit)).map(({ selector }) => selector),
    );

    const after = { ...files };
    for (const [file, text] of removalEdits(db, plan))
      if (text === null) delete after[file];
      else after[file] = text;
    expect(complaints(after, { noUnusedLocals: true, checkJs: true })).toEqual([]);
  });
});

test('dead reports nothing that runs, and everything nobody calls', async () => {
  await checkPrograms((program) => {
    const live = running(program);
    const { files, declarations } = dead(program.db);
    const deadFiles = new Set(files.map(({ file }) => file));
    const reported = new Set([
      ...program.units.filter(({ file }) => deadFiles.has(file)),
      ...declarations.flatMap(({ symbol, file, startLine }) => {
        const unit = program.unitOf(symbol);
        return unit ? [unit] : program.units.filter((one) => one.file === file && one.startLine === startLine);
      }),
    ]);
    for (const unit of reported) expect(live.has(unit)).toBe(false);
    const called = new Set(program.calls.filter(({ from, to }) => from !== to).map(({ to }) => to));
    for (const unit of program.units) if (!called.has(unit) && !live.has(unit)) expect(reported.has(unit)).toBe(true);
  });
});
