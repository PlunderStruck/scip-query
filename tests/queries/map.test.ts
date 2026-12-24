import { dirname } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { map, type PartsMap } from '../../src/queries/map/map.js';
import type { ConnectedFile, Declared, FileMap } from '../../src/queries/map/file-map.js';
import type { MapOffer } from '../../src/queries/map/offers.js';
import { mutualParts, type MapLink } from '../../src/queries/map/parts.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { checkPrograms, checkProgramsWith } from '../support/check-programs.js';
import { importGraph, reachable } from '../support/import-graph.js';
import { isInClass, type Program, type Unit } from '../support/program.js';

const shown = (rows: readonly ConnectedFile[]): string[] =>
  rows.map(({ file, relation }) => `${file} by ${relation}`).sort();

/** Files a file imports, and files whose units it calls without naming the file. */
function neighbours({ imports, calls }: Program, file: string, direction: 'from' | 'to'): string[] {
  const named = new Set(
    direction === 'from'
      ? imports.filter((one) => one.file === file).map(({ target }) => target)
      : imports.filter(({ target }) => target === file).map((one) => one.file),
  );
  const used = [
    ...calls.map(({ file, to }) => [file, to.file] as const),
    // A barrel names the unit it passes on, but in the file it imports.
    ...imports.flatMap((one) => (one.unit ? [[one.file, one.unit.file] as const] : [])),
  ].flatMap(([user, owner]) => {
    if (user === owner) return [];
    if (direction === 'from') return user === file ? [owner] : [];
    return owner === file ? [user] : [];
  });
  const rows = [...named].map((path) => `${path} by import`);
  for (const path of new Set(used)) if (!named.has(path)) rows.push(`${path} by symbol-use`);
  return rows.sort();
}

/** The files that name something, in an import or a use. */
const usersOf = ({ imports, calls }: Program, unit: Unit): Set<string> =>
  new Set([
    ...calls.filter(({ to }) => to === unit).map(({ file }) => file),
    ...imports.filter((one) => one.unit === unit).map(({ file }) => file),
  ]);

const partsMap = (db: ScipDatabase, target?: string): PartsMap => {
  const found = map(db, target);
  if (found.kind === 'file') throw new Error(`${target} is a file`);
  return found;
};

const fileMap = (db: ScipDatabase, target: string): FileMap => {
  const found = map(db, target);
  if (found.kind !== 'file') throw new Error(`${target} is a ${found.kind}`);
  return found;
};

test('the map of a file names every file on the other side of an import or a call, and who uses what it declares', async () => {
  await checkPrograms((program) => {
    for (const [file, text] of Object.entries(program.files)) {
      const { imports, importedBy, lines, declarations } = fileMap(program.db, file);
      expect(shown(imports)).toEqual(neighbours(program, file, 'from'));
      expect(shown(importedBy)).toEqual(neighbours(program, file, 'to'));
      expect(lines).toBe(text.split('\n').length - 1);
      const all = (nodes: readonly Declared[]): Declared[] => nodes.flatMap((node) => [node, ...all(node.children)]);
      const found = all(declarations).flatMap(({ symbol, usedBy, usedThroughBase, startLine, endLine }) => {
        const unit = symbol && program.unitOf(symbol);
        expect(usedThroughBase).toEqual([]);
        return unit ? [`${unit.selector} ${startLine}-${endLine} by ${usedBy.join(' ')}`] : [];
      });
      const own = program.units.filter((unit) => unit.file === file);
      expect(found.sort()).toEqual(
        own
          .map((unit) => {
            // An import names the class of a method.
            const users = isInClass(unit)
              ? program.calls.filter(({ to }) => to === unit).map((call) => call.file)
              : usersOf(program, unit);
            const [start, end] = isInClass(unit) ? [unit.nameLine, unit.endLine - 1] : [unit.startLine, unit.endLine];
            return `${unit.selector} ${start}-${end} by ${[...new Set(users)]
              .filter((user) => user !== file)
              .sort()
              .join(' ')}`;
          })
          .sort(),
      );
    }
  });
});

const links = (all: readonly MapLink[]): string[] => all.map(({ name, files }) => `${name} ${files}`);
const offered = (all: readonly MapOffer[]): string[] =>
  all.map(({ name, file, files }) => `${name} ${file} ${files}`).sort();

/** What files inside a part declare and files outside of it name. */
const offersOf = (program: Program, isInside: (file: string) => boolean): string[] =>
  program.units
    .filter(({ file }) => isInside(file))
    .flatMap((unit) => {
      const users = [...usersOf(program, unit)].filter((file) => !isInside(file)).length;
      const { name, file } = unit;
      return users
        ? [`${isInClass(unit) ? `${name[0]!.toUpperCase()}${name.slice(1)}Box` : name} ${file} ${users}`]
        : [];
    })
    .sort();

/** Pairs of files behind each link between two groups of files. */
function between({ imports }: Program, partOf: (file: string) => string): Map<string, number> {
  const found = new Map<string, number>();
  for (const pair of new Set(imports.map(({ file, target }) => `${file} ${target}`))) {
    const [from, to] = pair.split(' ').map(partOf) as [string, string];
    if (from !== to) found.set(`${from} ${to}`, (found.get(`${from} ${to}`) ?? 0) + 1);
  }
  return found;
}

/** Every file is in one part, and links and names are those of the files in it. */
function checkParts(
  program: Program,
  all: readonly string[],
  found: PartsMap,
  isIn: (part: string, file: string) => boolean,
): void {
  expect(found.files).toBe(all.length);
  const partOf = new Map<string, string>();
  for (const { name, files } of found.parts) {
    const inside = all.filter((file) => isIn(name, file));
    expect(inside).toHaveLength(files);
    for (const file of inside) {
      expect(partOf.has(file)).toBe(false);
      partOf.set(file, name);
    }
  }
  expect(partOf.size).toBe(all.length);

  const isShown = (link: string): boolean =>
    link.split(' ').every((name) => found.parts.some((part) => part.name === name));
  const expected = [...between(program, (file) => partOf.get(file) ?? '-')].filter(([link]) => isShown(link));
  const named = new Set(found.parts.map(({ name }) => name));
  const uses = found.parts.flatMap(({ name, dependsOn }) =>
    links(dependsOn.filter((to) => named.has(to.name))).map((to) => `${name} ${to}`),
  );
  const users = found.parts.flatMap(({ name, usedBy }) =>
    usedBy.filter((from) => named.has(from.name)).map((from) => `${from.name} ${name} ${from.files}`),
  );
  expect(uses.sort()).toEqual(expected.map(([link, count]) => `${link} ${count}`).sort());
  expect(users.sort()).toEqual(uses);
  for (const { name, offers } of found.parts)
    expect(offered(offers)).toEqual(offersOf(program, (file) => partOf.get(file) === name));
}

const inFolder = (name: string, file: string): boolean =>
  file === name || file.startsWith(`${name}/`) || (name.endsWith('/*') && dirname(file) === name.slice(0, -2));

test('the map of a project puts every file in one part and counts what goes between parts', async () => {
  await checkPrograms((program) => {
    const { db, project, files } = program;
    const all = Object.keys(files);
    const found = partsMap(db);
    expect([found.kind, found.of, found.basis]).toEqual(['project', null, 'folders']);
    expect([found.offers, found.dependsOn, found.usedBy]).toEqual([[], [], []]);
    checkParts(program, all, found, inFolder);

    // A declared boundary is one part, and everything else is still divided by folder.
    const [first] = all;
    const declared = project.open({ architecture: { boundaries: [{ name: 'declared', paths: [first!] }] } });
    try {
      const outside = (name: string, file: string): boolean => file !== first && inFolder(name, file);
      const withBoundary = partsMap(declared);
      expect(withBoundary.basis).toBe('boundaries');
      checkParts(program, all, withBoundary, (name, file) =>
        name === 'declared' ? file === first : outside(name, file),
      );
    } finally {
      declared.close();
    }
  });
});

test('the map of a folder also tells what connects it to the rest', async () => {
  await checkPrograms((program) => {
    const all = Object.keys(program.files);
    for (const folder of new Set(all.map((file) => dirname(file)))) {
      const inside = all.filter((file) => file.startsWith(`${folder}/`));
      const isInside = (file: string): boolean => inside.includes(file);
      const found = partsMap(program.db, folder);
      expect([found.kind, found.of]).toEqual(['folder', folder]);
      checkParts(program, inside, found, inFolder);
      const pairs = [...between(program, (file) => (isInside(file) ? 'in' : 'out'))];
      const sum = (all: readonly MapLink[]): number => all.reduce((total, { files }) => total + files, 0);
      expect([sum(found.dependsOn), sum(found.usedBy)]).toEqual(
        ['in out', 'out in'].map((link) => pairs.find(([name]) => name === link)?.[1] ?? 0),
      );
      expect(offered(found.offers)).toEqual(offersOf(program, isInside));
      for (const { name } of [...found.dependsOn, ...found.usedBy]) {
        expect(inFolder(folder, name)).toBe(false);
        expect(all.some((file) => inFolder(name, file))).toBe(true);
      }
    }
  });
});

test('a map starts at what is published and counts the files behind it', async () => {
  await checkProgramsWith(fc.nat(), async (program, pick) => {
    const all = Object.keys(program.files);
    const main = all[pick % all.length]!;
    const { project } = program;
    project.write({ 'package.json': JSON.stringify({ name: 'example', type: 'module', exports: `./${main}` }) });
    await project.index();
    const db = project.open();
    try {
      expect(partsMap(db).starts).toEqual([
        {
          file: main,
          reason: 'package',
          behind: [...reachable(importGraph(program), main)].filter((file) => file !== main).length,
        },
      ]);
    } finally {
      db.close();
    }
  });
});

test('two parts that depend on each other are named once, with the weaker direction second', async () => {
  const link = fc.record({ from: fc.nat(5), to: fc.nat(5), files: fc.integer({ min: 1, max: 9 }) });
  await fc.assert(
    fc.asyncProperty(fc.uniqueArray(link, { selector: ({ from, to }) => `${from} ${to}` }), async (all) => {
      const between = all.filter(({ from, to }) => from !== to);
      const parts = Array.from({ length: 6 }, (_, at) => ({
        name: `${at}`,
        files: 1,
        offers: [],
        dependsOn: between.filter(({ from }) => from === at).map(({ to, files }) => ({ name: `${to}`, files })),
        usedBy: between.filter(({ to }) => to === at).map(({ from, files }) => ({ name: `${from}`, files })),
      }));
      const back = ({ from, to }: { from: number; to: number }): number | undefined =>
        between.find((one) => one.from === to && one.to === from)?.files;
      const found = mutualParts(parts);
      for (const {
        files: [there, weaker],
      } of found)
        expect(there).toBeGreaterThanOrEqual(weaker);
      expect(found.map(({ parts: [one, other], files }) => `${one} ${other} ${files}`).sort()).toEqual(
        between
          .filter((one) => one.files > (back(one) ?? Infinity) || (one.files === back(one) && one.from < one.to))
          .map((one) => `${one.from} ${one.to} ${one.files},${back(one)}`)
          .sort(),
      );
    }),
  );
});
