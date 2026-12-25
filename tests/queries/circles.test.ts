import fc from 'fast-check';
import { expect, test } from 'vitest';
import { lightestCover, type Pair } from '../../src/analysis/lightest-cover.js';
import { stronglyConnectedComponents } from '../../src/analysis/strongly-connected-components.js';
import { type CycleStep, loadCycles } from '../../src/queries/graph/cycles.js';
import { wayOut } from '../../src/queries/graph/untangle.js';
import { projectImports } from '../../src/storage/file-imports.js';
import { wrongWith } from '../support/after-way-out.js';
import { checkPrograms } from '../support/check-programs.js';
import { compile, complaints, pathIn } from '../support/compiler.js';
import { type Graph, importGraph, reachable } from '../support/import-graph.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';
import { tangledPrograms } from '../support/tangled-program.js';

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

test('every circle of imports is found, with a shortest way around', async () => {
  await checkPrograms((program) => {
    const eager = importGraph(program, (form) => form !== 'dynamic');
    const found = loadCycles(projectImports(program.db));
    expect(found.map(({ files }) => files.join(' ')).sort()).toEqual(circles(eager));

    const isImport = ({ from, to, line }: CycleStep): boolean =>
      program.imports.some((one) => one.file === from && one.target === to && one.line === line);
    for (const { files, steps } of found) {
      expect(steps.every(isImport)).toBe(true);
      expect(steps.map(({ to }) => to)).toEqual([...steps.slice(1), steps[0]!].map(({ from }) => from));
      expect(steps).toHaveLength(shortestCircle(eager, files));
    }
  });
});

test('the examples for tangled programs name nothing that is not there', async () => {
  await fc.assert(
    fc.asyncProperty(tangledPrograms, async (files) => {
      const isMissing = (one: string): boolean => /Cannot find|no exported member|expected|does not exist/.test(one);
      expect(complaints(files).filter(isMissing)).toEqual([]);
    }),
    { numRuns: Math.ceil(RUNS / 3) },
  );
});

test('who follows the way out of a circle has none left', async () => {
  await fc.assert(
    fc.asyncProperty(tangledPrograms, async (files) => {
      await withProject(files, (db) => {
        const imports = projectImports(db);
        const program = compile(files);
        for (const circle of loadCycles(imports)) {
          const plan = wayOut(db, circle.files, imports);
          expect(wrongWith(program, circle.files, plan, pathIn), JSON.stringify(plan, null, 1)).toEqual([]);
        }
      });
    }),
  );
});

const coverArb = fc
  .record({
    weights: fc.array(fc.integer({ min: 1, max: 9 }), { minLength: 2, maxLength: 9 }),
    lists: fc.array(fc.array(fc.tuple(fc.nat(99), fc.nat(99)), { maxLength: 6 }), { maxLength: 3 }),
    limit: fc.option(fc.integer({ min: 1, max: 30 })),
  })
  .map(({ weights, lists, limit }) => ({
    weights,
    limit: limit ?? undefined,
    // As in code without loops, only later nodes lead to earlier ones, and what is between two leads on.
    lists: lists.map((pairs) =>
      pairs
        .map(([first, second]) => [first % weights.length, second % weights.length].sort((left, right) => right - left))
        .flatMap(([first, second]) => (first === second ? [] : [{ first: first!, second: second! }])),
    ),
  }));

/** The least weight of nodes with one of each pair, by trying all. */
function leastWeight(weights: readonly number[], pairs: readonly Pair[]): number {
  let least = Infinity;
  for (let chosen = 0; chosen < 1 << weights.length; chosen++) {
    const isChosen = (node: number): boolean => ((chosen >> node) & 1) === 1;
    if (pairs.every(({ first, second }) => isChosen(first) || isChosen(second)))
      least = Math.min(
        least,
        weights.reduce((sum, weight, node) => sum + (isChosen(node) ? weight : 0), 0),
      );
  }
  return least;
}

/** With every pair that follows from others. */
function closed(nodes: number, pairs: readonly Pair[]): Pair[] {
  const all = new Set(pairs.map(({ first, second }) => first * nodes + second));
  for (let between = 0; between < nodes; between++)
    for (let first = 0; first < nodes; first++)
      for (let second = 0; second < nodes; second++)
        if (all.has(first * nodes + between) && all.has(between * nodes + second)) all.add(first * nodes + second);
  return [...all].map((one) => ({ first: Math.floor(one / nodes), second: one % nodes }));
}

test('what is chosen to move has one of each pair and the least weight', async () => {
  await fc.assert(
    fc.asyncProperty(coverArb, async ({ weights, lists, limit }) => {
      const pairs = closed(weights.length, lists.flat());
      const least = leastWeight(weights, pairs);
      const cover = lightestCover(Float64Array.from(weights), [pairs], limit);
      if (limit !== undefined && least >= limit) {
        expect(cover).toBeNull();
        return;
      }
      expect(cover!.weight).toBe(least);
      expect(cover!.nodes.reduce((sum, node) => sum + weights[node]!, 0)).toBe(least);
      expect(pairs.every(({ first, second }) => cover!.nodes.includes(first) || cover!.nodes.includes(second))).toBe(
        true,
      );
    }),
    { numRuns: RUNS * 5 },
  );
});

const graphs = fc.array(fc.tuple(fc.nat(11), fc.nat(11)), { maxLength: 40 }).map((pairs) => {
  const graph = new Map<string, Set<string>>();
  for (const [from, to] of pairs)
    if (from !== to) graph.set(`${from}`, (graph.get(`${from}`) ?? new Set()).add(`${to}`));
  return graph;
});

test('nodes that all lead to each other form one group, and groups come after those they lead to', async () => {
  await fc.assert(
    fc.asyncProperty(graphs, async (graph) => {
      const groups = stronglyConnectedComponents(graph);
      const nodes = groups.flat();
      expect(new Set(nodes)).toEqual(new Set([...graph].flatMap(([from, targets]) => [from, ...targets])));
      expect(new Set(nodes).size).toBe(nodes.length);
      expect(
        groups
          .filter((group) => group.length > 1)
          .map((group) => group.sort().join(' '))
          .sort(),
      ).toEqual(circles(graph));
      const place = new Map(groups.flatMap((group, at) => group.map((node) => [node, at] as const)));
      for (const [node, targets] of graph)
        for (const target of targets) expect(place.get(target)).toBeLessThanOrEqual(place.get(node)!);
    }),
    { numRuns: RUNS * 5 },
  );
});
