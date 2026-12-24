import { expect, test } from 'vitest';
import { cycles, type CycleStep } from '../../src/queries/graph/cycles.js';
import { deps, rdeps, type DepResult } from '../../src/queries/navigation/deps.js';
import { system } from '../../src/queries/navigation/system.js';
import { checkPrograms } from '../support/check-programs.js';
import type { Program } from '../support/program.js';

type Graph = ReadonlyMap<string, ReadonlySet<string>>;

const shown = (rows: readonly DepResult[]): string[] =>
  rows.map(({ relativePath, relation }) => `${relativePath} by ${relation}`).sort();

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

function importGraph(program: Program, isEager: (form: string) => boolean = () => true): Graph {
  const graph = new Map<string, Set<string>>();
  for (const { file, target, form } of program.imports)
    if (isEager(form)) graph.set(file, (graph.get(file) ?? new Set()).add(target));
  return graph;
}

function reachable(graph: Graph, start: string): Set<string> {
  const found = new Set<string>();
  const waiting = [start];
  for (const file of waiting)
    for (const target of graph.get(file) ?? [])
      if (!found.has(target)) {
        found.add(target);
        waiting.push(target);
      }
  return found;
}

/** Groups of files that can all reach each other. */
function circles(graph: Graph): string[] {
  const groups = new Set<string>();
  for (const file of graph.keys()) {
    const around = [...reachable(graph, file)].filter((other) => reachable(graph, other).has(file));
    if (around.length > 1) groups.add(around.sort().join(' '));
  }
  return [...groups].sort();
}

function shortestCircle(graph: Graph, files: readonly string[]): number {
  let best = Infinity;
  for (const start of files) {
    const distance = new Map([[start, 0]]);
    for (const [file, steps] of distance)
      for (const target of graph.get(file) ?? []) {
        if (target === start) best = Math.min(best, steps + 1);
        else if (!distance.has(target)) distance.set(target, steps + 1);
      }
  }
  return best;
}

test('deps and rdeps name every file on the other side of an import or a call', async () => {
  await checkPrograms((program) => {
    for (const file of Object.keys(program.files)) {
      expect(shown(deps(program.db, file))).toEqual(neighbours(program, file, 'from'));
      expect(shown(rdeps(program.db, file))).toEqual(neighbours(program, file, 'to'));
    }
  });
});

test('cycles finds every circle, tells which ones matter while loading, and shows a shortest way around', async () => {
  await checkPrograms((program) => {
    const eager = importGraph(program, (form) => form !== 'dynamic');
    const all = importGraph(program);
    const found = cycles(program.db);
    const loading = found.filter(({ kind }) => kind === 'load').map(({ files }) => files.join(' '));
    expect([...loading].sort()).toEqual(circles(eager));
    const inLoading = new Set(loading.flatMap((files) => files.split(' ')));
    const others = circles(all).filter((files) => !files.split(' ').some((file) => inLoading.has(file)));
    const deferred = found.filter(({ kind }) => kind === 'deferred').map(({ files }) => files.join(' '));
    expect(deferred.sort()).toEqual(others);
    expect(found).toHaveLength(loading.length + deferred.length);

    const isImport = ({ from, to, line }: CycleStep): boolean =>
      program.imports.some((one) => one.file === from && one.target === to && one.line === line);
    for (const { kind, files, steps } of found) {
      expect(steps.every(isImport)).toBe(true);
      expect(steps.map(({ to }) => to)).toEqual([...steps.slice(1), steps[0]!].map(({ from }) => from));
      expect(steps).toHaveLength(shortestCircle(kind === 'load' ? eager : all, files));
    }
  });
});

test('system puts every file in one part and counts the imports between parts', async () => {
  await checkPrograms((program) => {
    const { files, parts } = system(program.db);
    const all = Object.keys(program.files);
    expect(files).toBe(all.length);
    const partOf = new Map<string, string>();
    for (const { name, files: count } of parts) {
      const inside = all.filter(
        (file) =>
          file === name ||
          file.startsWith(`${name}/`) ||
          (name.endsWith('/*') && file.slice(0, file.lastIndexOf('/')) === name.slice(0, -2)),
      );
      expect(inside).toHaveLength(count);
      for (const file of inside) {
        expect(partOf.has(file)).toBe(false);
        partOf.set(file, name);
      }
    }
    expect(partOf.size).toBe(all.length);

    const pairs = new Set(program.imports.map(({ file, target }) => `${file} ${target}`));
    const between = new Map<string, number>();
    for (const pair of pairs) {
      const [from, to] = pair.split(' ').map((file) => partOf.get(file)!) as [string, string];
      if (from !== to) between.set(`${from} ${to}`, (between.get(`${from} ${to}`) ?? 0) + 1);
    }
    const expected = [...between].map(([link, count]) => `${link} ${count}`).sort();
    const uses = parts.flatMap(({ name, dependsOn }) => dependsOn.map((to) => `${name} ${to.name} ${to.files}`));
    const users = parts.flatMap(({ name, usedBy }) => usedBy.map((from) => `${from.name} ${name} ${from.files}`));
    expect(uses.sort()).toEqual(expected);
    expect(users.sort()).toEqual(expected);
  });
});
