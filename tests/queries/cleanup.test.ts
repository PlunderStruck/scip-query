import fc from 'fast-check';
import { expect, test } from 'vitest';
import type { ScipQueryConfig } from '../../src/domain/types.js';
import { cleanupPlan } from '../../src/queries/cleanup/cleanup-plan.js';
import { dead } from '../../src/queries/cleanup/dead.js';
import { removalEdits } from '../../src/runtime/cleanup/removal-edits.js';
import { verifyCleanup } from '../../src/runtime/cleanup/verify.js';
import { resolveSymbol } from '../../src/symbols/symbol-lookup.js';
import { checkPrograms, checkProgramsWith, type IndexedProgram, unitsIn } from '../support/check-programs.js';
import { complaints } from '../support/compiler.js';
import { javascriptPrograms } from '../support/javascript.js';
import { MAIN, programs, type Unit } from '../support/program.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

function reach<T>(from: Iterable<T>, next: (one: T) => Iterable<T>): Set<T> {
  const found = new Set(from);
  for (const one of found) for (const other of next(one)) found.add(other);
  return found;
}

/** Something a project may say is used from outside, by numbers to be taken modulo the count. */
const roots = fc.option(fc.record({ how: fc.constantFrom('symbol', 'file', 'folder'), which: fc.nat(200) }), {
  freq: 3,
});

interface Root {
  config: Pick<ScipQueryConfig, 'entryRoots'>;
  /** Files loaded from outside, and of those the ones whose exports may be used. */
  loads: readonly string[];
  opens: readonly string[];
  /** Used from outside itself. */
  unit?: Unit;
}

function rootOf({ db, files, units }: IndexedProgram, choice: { how: string; which: number } | null): Root {
  if (!choice) return { config: {}, loads: [], opens: [] };
  const paths = Object.keys(files).sort();
  const file = paths[choice.which % paths.length]!;
  if (choice.how === 'file') return { config: { entryRoots: { files: [file] } }, loads: [file], opens: [file] };
  if (choice.how === 'folder') {
    const prefix = file.slice(0, file.lastIndexOf('/') + 1);
    const inside = paths.filter((path) => path.startsWith(prefix));
    return { config: { entryRoots: { pathPrefixes: [prefix] } }, loads: inside, opens: inside };
  }
  const unit = units[choice.which % units.length]!;
  const { symbol } = resolveSymbol(db, unit.selector).match!;
  const pattern = `^${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  return { config: { entryRoots: { symbolPatterns: [pattern] } }, loads: [unit.file], opens: [], unit };
}

/** Units that may run when a program starts from the calls of its main file, or from outside. */
function running({ files, units, calls, imports }: IndexedProgram, { loads, opens, unit: named }: Root): Set<Unit> {
  const leadingTo = new Set(imports.map(({ target }) => target));
  const isEntry = (file: string): boolean =>
    !leadingTo.has(file) &&
    !units.some((unit) => unit.file === file && (unit.exported || unit.isDefault)) &&
    !imports.some((one) => one.file === file && one.form.startsWith('reexport'));
  const loadedFiles = reach([...Object.keys(files).filter(isEntry), ...loads], (file) =>
    imports.filter((one) => one.file === file).map(({ target }) => target),
  );
  const open = reach(opens, (file) =>
    imports.filter((one) => one.file === file && one.form === 'reexport-all').map(({ target }) => target),
  );
  // Something like `lazy(() => import('./page'))` takes the default export without naming it.
  const lazy = new Set(
    imports.filter(({ file, form }) => form === 'dynamic' && loadedFiles.has(file)).map(({ target }) => target),
  );
  return reach(
    [
      ...calls.filter(({ from }) => from === null).map(({ to }) => to),
      ...units.filter(({ file, isDefault }) => isDefault && lazy.has(file)),
      ...units.filter(({ file, exported, isDefault }) => (exported || isDefault) && open.has(file)),
      ...imports.flatMap(({ file, form, unit }) => (form === 'reexport' && unit && open.has(file) ? [unit] : [])),
      ...(named ? [named] : []),
    ],
    (unit) => calls.filter(({ from }) => from === unit).map(({ to }) => to),
  );
}

test('cleanup-plan removes exactly what never runs, and the rest still compiles', async () => {
  await checkProgramsWith(roots, (program, choice) => {
    const { project, units, files } = program;
    const root = rootOf(program, choice);
    const live = running(program, root);
    // Settings that name a file do not run it.
    project.write({ '.scipquery.json': JSON.stringify({ named: Object.keys(files) }) });
    const db = project.open(root.config);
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
    db.close();
    // The compiler knows of no use from outside a file.
    const noUnusedLocals = root.unit?.exported !== false;
    expect(complaints(after, { noUnusedLocals, checkJs: true })).toEqual([]);
  });
});

test('verifying a plan accepts a right one, whatever else has the names that go, and refuses one that takes too much', async () => {
  await fc.assert(
    fc.asyncProperty(programs, fc.nat(999), async (program, which) => {
      const main = program.files[MAIN]!;
      const strange = [...new Set(program.units.map(({ name }) => name))].filter(
        (name) => !new RegExp(`\\b${name}\\b`).test(main),
      );
      // Like `describe` in a test, these come from somewhere else.
      const files = { ...program.files, [MAIN]: `${main}\n${strange.map((name) => `void ${name};`).join('\n')}\n` };
      await withProject(files, (db, project) => {
        const plan = cleanupPlan(db);
        expect(verifyCleanup(db, plan).verification).toMatchObject({ ok: true, dangling: [] });

        const unitOf = unitsIn(db, program);
        const live = running({ ...program, files, db, unitOf, project }, { config: {}, loads: [], opens: [] });
        // A method that is gone would take the types of the whole project to find.
        const needed = program.units.filter(
          (unit) =>
            (unit.kind === 'function' || unit.kind === 'arrow') &&
            program.calls.some(
              ({ from, to, file }) =>
                to === unit &&
                from !== unit &&
                (from === null || live.has(from)) &&
                (file === unit.file ||
                  program.imports.some((one) => one.file === file && one.unit === unit && !one.required)),
            ),
        );
        if (needed.length === 0) return;
        const unit = needed[which % needed.length]!;
        const { symbol, symbolId, relativePath: file, startLine, endLine } = resolveSymbol(db, unit.selector).match!;
        const loc = endLine - startLine + 1;
        const { name, exported } = unit;
        const more = { file, startLine, endLine, loc, symbol, symbolId, name, exported, usedBy: [] };
        const { ok, dangling } = verifyCleanup(db, {
          ...plan,
          declarations: [...plan.declarations, more],
        }).verification;
        expect(ok).toBe(false);
        expect(dangling.length).toBeGreaterThan(0);
      });
    }),
    // The compiler reads its library twice for each.
    { numRuns: Math.ceil(RUNS / 3) },
  );
});

test('dead reports nothing that runs, and everything nobody calls', async () => {
  await checkProgramsWith(roots, (program, choice) => {
    const root = rootOf(program, choice);
    const live = running(program, root);
    const db = program.project.open(root.config);
    const { files, declarations } = dead(db);
    db.close();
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

test('dead calls an export needless exactly when only its own file uses it', async () => {
  await checkPrograms((program) => {
    const { db, units, calls, imports, unitOf, files } = program;
    const { needlessExports, files: unused } = dead(db);
    const inUse = (unit: Unit): boolean => !unused.some(({ file }) => file === unit.file);
    const usedElsewhere = (unit: Unit): boolean =>
      calls.some(({ to, file }) => to === unit && file !== unit.file) || imports.some((one) => one.unit === unit);
    const usedAtHome = (unit: Unit): boolean =>
      calls.some(({ from, to, file }) => to === unit && from !== unit && file === unit.file);
    expect(needlessExports.flatMap(({ symbol }) => unitOf(symbol)?.selector ?? []).sort()).toEqual(
      units
        .filter(({ kind }) => kind === 'function' || kind === 'arrow')
        .filter((unit) => unit.exported && !unit.isDefault)
        .filter((unit) => inUse(unit) && usedAtHome(unit) && !usedElsewhere(unit))
        .map(({ selector }) => selector)
        .sort(),
    );

    const after = { ...files };
    for (const { file, startLine } of needlessExports) {
      const lines = after[file]!.split('\n');
      lines[startLine] = lines[startLine]!.replace(/^export /, '');
      after[file] = lines.join('\n');
    }
    expect(complaints(after, { checkJs: true })).toEqual([]);
  });
});

test('dead asks nobody to take the export off a type in a comment, which has none', async () => {
  await fc.assert(
    fc.asyncProperty(javascriptPrograms, ({ files }) =>
      withProject(files, (db) => {
        for (const { file, startLine } of dead(db).needlessExports)
          if (!file.endsWith('.ts')) expect(files[file]!.split('\n')[startLine]).toMatch(/^\w/);
      }),
    ),
    { numRuns: Math.ceil(RUNS / 3) },
  );
});
