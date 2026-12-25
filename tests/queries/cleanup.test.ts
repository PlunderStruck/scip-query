import fc from 'fast-check';
import { expect, test } from 'vitest';
import type { ScipQueryConfig } from '../../src/domain/types.js';
import { dead } from '../../src/queries/cleanup/dead.js';
import type { UnusedDeclaration } from '../../src/queries/cleanup/unused.js';
import { removalEdits } from '../../src/runtime/cleanup/removal-edits.js';
import { verifyCleanup } from '../../src/runtime/cleanup/verify.js';
import { resolveSymbol } from '../../src/symbols/symbol-lookup.js';
import { checkPrograms, checkProgramsWith, type IndexedProgram, unitsIn } from '../support/check-programs.js';
import { complaints } from '../support/compiler.js';
import { javascriptPrograms } from '../support/javascript.js';
import { MAIN, programs, type Unit } from '../support/program.js';
import { filledPrograms } from '../support/filled-program.js';
import { type Files, withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';
import { typedPrograms } from '../support/typed-program.js';

function reach<T>(from: Iterable<T>, next: (one: T) => Iterable<T>): Set<T> {
  const found = new Set(from);
  for (const one of found) for (const other of next(one)) found.add(other);
  return found;
}

/** What a project says beside its code, by numbers to be taken modulo the count: what is used from outside. */
const roots = fc.option(fc.record({ how: fc.constantFrom('symbol', 'file', 'folder', 'text'), which: fc.nat(200) }), {
  freq: 4,
});

interface Root {
  config: Pick<ScipQueryConfig, 'entryRoots'>;
  /** Files loaded from outside, and of those the ones whose exports may be used. */
  loads: readonly string[];
  opens: readonly string[];
  /** Used from outside itself. */
  unit?: Unit;
  /** What the settings of some tool say, and the file they may mean by it. */
  said?: string;
  named?: string;
}

function rootOf({ db, files, units }: IndexedProgram, choice: { how: string; which: number } | null): Root {
  if (!choice) return { config: {}, loads: [], opens: [] };
  const paths = Object.keys(files).sort();
  const file = paths[choice.which % paths.length]!;
  if (choice.how === 'text') {
    // A whole path in the settings of a tool is what it loads. Without the ending it may be something else.
    if (choice.which % 3 === 0) return { config: {}, loads: [file], opens: [file], said: file };
    return { config: {}, loads: [], opens: [], said: file.replace(/\.\w+$/, ''), named: file };
  }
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

interface Running {
  files: ReadonlySet<string>;
  /** Units that may run when a program starts from the calls of its main file, or from outside. */
  units: ReadonlySet<Unit>;
  /** Files that only run if whoever names them loads them. */
  mentioned: readonly string[];
}

function running({ files, units, calls, imports }: IndexedProgram, { loads, opens, unit: root, named }: Root): Running {
  const leadingTo = new Set(imports.map(({ target }) => target));
  const isEntry = (file: string): boolean =>
    !leadingTo.has(file) &&
    !units.some((unit) => unit.file === file && (unit.exported || unit.isDefault)) &&
    !imports.some((one) => one.file === file && one.form.startsWith('reexport'));
  const importedBy = (file: string): string[] => imports.filter((one) => one.file === file).map(({ target }) => target);
  const surely = reach([...Object.keys(files).filter(isEntry), ...loads], importedBy);
  const mentioned = named !== undefined && !surely.has(named) ? [named] : [];
  const loadedFiles = reach([...surely, ...mentioned], importedBy);
  const open = reach([...opens, ...mentioned], (file) =>
    imports.filter((one) => one.file === file && one.form === 'reexport-all').map(({ target }) => target),
  );
  // Something like `lazy(() => import('./page'))` takes the default export without naming it.
  const lazy = new Set(
    imports.filter(({ file, form }) => form === 'dynamic' && loadedFiles.has(file)).map(({ target }) => target),
  );
  const live = reach(
    [
      ...calls.filter(({ from }) => from === null).map(({ to }) => to),
      ...units.filter(({ file, isDefault }) => isDefault && lazy.has(file)),
      ...units.filter(({ file, exported, isDefault }) => (exported || isDefault) && open.has(file)),
      ...imports.flatMap(({ file, form, unit }) => (form === 'reexport' && unit && open.has(file) ? [unit] : [])),
      ...(root ? [root] : []),
    ],
    (unit) => calls.filter(({ from }) => from === unit).map(({ to }) => to),
  );
  return { files: loadedFiles, units: live, mentioned };
}

/** Units that go when all unused code of a scope goes, with what only that needs, and the rest stays. */
function goneWith({ units, calls, imports }: IndexedProgram, live: Running, isInScope: (file: string) => boolean) {
  // A file nothing loads goes as a whole or not at all.
  type Piece = Unit | string;
  const pieceOf = (unit: Unit): Piece => (live.files.has(unit.file) ? unit : unit.file);
  const fileOf = (piece: Piece): string => (typeof piece === 'string' ? piece : piece.file);
  const unused = new Set<Piece>([
    ...units.filter((unit) => !live.units.has(unit)).map(pieceOf),
    ...imports.flatMap(({ file, target }) => [file, target].filter((one) => !live.files.has(one))),
  ]);
  const needs = (piece: Piece): Piece[] =>
    [
      ...calls
        .filter(({ from, file }) => (typeof piece === 'string' ? file === piece : from === piece))
        .map(({ to }) => pieceOf(to)),
      ...imports.filter(({ file }) => file === piece).map(({ target }) => target),
    ].filter((one) => unused.has(one));
  const going = reach(
    [...unused].filter((piece) => isInScope(fileOf(piece))),
    needs,
  );
  const staying = reach(
    [...unused].filter((piece) => !going.has(piece)),
    needs,
  );
  return units.filter((unit) => unused.has(pieceOf(unit)) && !staying.has(pieceOf(unit)));
}

const scopes = fc.option(fc.record({ which: fc.nat(200), depth: fc.nat(3) }), { freq: 2 });

test('dead lists exactly what never runs, in a scope too, and the rest compiles without it', async () => {
  await checkProgramsWith(fc.tuple(roots, scopes), async (program, [choice, part]) => {
    const { project, units, files } = program;
    const root = rootOf(program, choice);
    const live = running(program, root);
    if (root.said) {
      project.write({ 'tool.yml': `use:\n  - path: "${root.said}"\n` });
      await project.index();
    }
    const paths = Object.keys(files);
    const steps = part ? paths[part.which % paths.length]!.split('/') : [];
    const scope = part ? steps.slice(0, 1 + (part.depth % steps.length)).join('/') : undefined;
    const isInScope = (file: string): boolean => !scope || file === scope || file.startsWith(`${scope}/`);

    const db = project.open(root.config);
    const found = dead(db, { paths: scope === undefined ? [] : [scope] });
    const goneFiles = new Set(found.files.map(({ file }) => file));
    const gone = units.filter(
      ({ file, startLine, nameLine }) =>
        goneFiles.has(file) ||
        found.declarations.some(
          (one) => one.file === file && (one.startLine === startLine || one.startLine === nameLine),
        ),
    );
    const expected = goneWith(program, live, isInScope);
    expect(gone.map(({ selector }) => selector)).toEqual(expected.map(({ selector }) => selector));
    expect(found.mentionedFiles.map(({ file, mention }) => ({ file, mention }))).toEqual(
      live.mentioned.filter(isInScope).map((file) => ({ file, mention: { file: 'tool.yml', line: 1 } })),
    );
    expect(found.unread).toEqual([]);

    const after = { ...files };
    for (const [file, text] of removalEdits(db, found))
      if (text === null) delete after[file];
      else after[file] = text;
    db.close();
    // The compiler knows of no use from outside a file, and what is unused elsewhere stays.
    const noUnusedLocals = root.unit?.exported !== false && scope === undefined;
    expect(complaints(after, { noUnusedLocals, checkJs: true })).toEqual([]);
  });
});

/** Without the lines, which move when something above them goes. */
const complaintsOf = (files: Files, options: Parameters<typeof complaints>[1]): Set<string> =>
  new Set(complaints(files, options).map((one) => one.replace(/:\d+ /, ' ')));

/** What was to go and is there as before. */
const stillThere = (declarations: readonly UnusedDeclaration[], before: Files, after: Files): string[] =>
  declarations
    .filter(({ file, startLine, endLine }) => {
      const text = before[file]!.split('\n')
        .slice(startLine, endLine + 1)
        .join('\n');
      const times = (files: Files): number => (files[file] ?? '').split(text).length;
      return times(after) === times(before);
    })
    .map(({ file, name }) => `${file}/${name}`);

test.each([
  ['TypeScript', typedPrograms, {}],
  ['TypeScript with values written out', filledPrograms, {}],
  ['JavaScript', javascriptPrograms, { checkJs: true, strictPropertyInitialization: false, noImplicitAny: false }],
])('in %s, the compiler misses nothing that dead takes out', async (_language, language, options) => {
  await fc.assert(
    fc.asyncProperty(language, fc.nat(999), ({ files }, which) =>
      withProject(files, (_, project) => {
        const before = complaintsOf(files, { ...options, noUnusedLocals: true });
        // A few programs do not compile, and say so in other words once something is gone.
        if ([...before].some((one) => !/ (?:declared but|unused)/.test(one))) return;
        const paths = Object.keys(files).filter((path) => /\.[cm]?[jt]sx?$/.test(path));
        const db = project.open({ entryRoots: { files: [paths[which % paths.length]!] } });
        const after: Record<string, string> = { ...files };
        const found = dead(db);
        for (const [file, text] of removalEdits(db, found))
          if (text === null) delete after[file];
          else after[file] = text;
        db.close();
        expect(stillThere(found.declarations, files, after)).toEqual([]);
        const now = complaintsOf(after, { ...options, noUnusedLocals: true });
        // An import in a comment stays when nothing uses it anymore, and so does a value whose making does something.
        const staying = [
          ...Object.values(after).flatMap((text) => text.match(/@import .*/g) ?? []),
          ...found.unread.map(({ name }) => name),
        ].join();
        const mayStay = (one: string): boolean =>
          new RegExp(`\\b${/'(\w+)' is declared but/.exec(one)?.[1] ?? '-'}\\b`).test(staying);
        expect([...now].filter((one) => !before.has(one) && !mayStay(one))).toEqual([]);
      }),
    ),
    { numRuns: RUNS, endOnFailure: true },
  );
});

test('a patch is given for what is unused, whatever else has the names that go, and refused when it takes too much', async () => {
  await fc.assert(
    fc.asyncProperty(programs, fc.nat(999), async (program, which) => {
      const main = program.files[MAIN]!;
      const strange = [...new Set(program.units.map(({ name }) => name))].filter(
        (name) => !new RegExp(`\\b${name}\\b`).test(main),
      );
      // Like `describe` in a test, these come from somewhere else.
      const files = { ...program.files, [MAIN]: `${main}\n${strange.map((name) => `void ${name};`).join('\n')}\n` };
      await withProject(files, (db, project) => {
        const plan = dead(db);
        expect(verifyCleanup(db, plan).verification).toMatchObject({ ok: true, dangling: [] });

        const unitOf = unitsIn(db, program);
        const live = running({ ...program, files, db, unitOf, project }, { config: {}, loads: [], opens: [] }).units;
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

test('dead calls an export needless exactly when only its own file uses it', async () => {
  await checkPrograms((program) => {
    const { db, units, calls, imports, unitOf, files } = program;
    const { needlessExports, files: unused, declarations } = dead(db);
    const gone = new Set(declarations.map(({ symbol }) => unitOf(symbol)));
    const inUse = (unit: Unit): boolean => !gone.has(unit) && !unused.some(({ file }) => file === unit.file);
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
