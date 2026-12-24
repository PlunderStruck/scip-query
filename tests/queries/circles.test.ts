import fc from 'fast-check';
import { expect, test } from 'vitest';
import { stronglyConnectedComponents } from '../../src/analysis/strongly-connected-components.js';
import { circleCuts, cutsOf } from '../../src/queries/graph/circle-cuts.js';
import { type CycleStep, loadCycles } from '../../src/queries/graph/cycles.js';
import { projectImports } from '../../src/storage/file-imports.js';
import { checkPrograms } from '../support/check-programs.js';
import { type Graph, importGraph, reachable } from '../support/import-graph.js';
import { RUNS } from '../support/runs.js';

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

type Pair = readonly [from: string, to: string];

const graphOf = (pairs: readonly Pair[]): Graph => {
  const graph = new Map<string, Set<string>>();
  for (const [from, to] of pairs) graph.set(from, (graph.get(from) ?? new Set()).add(to));
  return graph;
};
const inCircles = (graph: Graph): number => circles(graph).join(' ').split(' ').filter(Boolean).length;

/** Without the cuts no circle is left, each of them would close one again, and what is said to be left is. */
function checkCuts(pairs: readonly Pair[], cuts: readonly (Pair & { left?: number })[]): void {
  const isCut = new Set(cuts.map(String));
  const kept = pairs.filter((pair) => !isCut.has(String(pair)));
  expect(kept).toHaveLength(pairs.length - cuts.length);
  expect(circles(graphOf(kept))).toEqual([]);
  for (const cut of cuts) expect(circles(graphOf([...kept, cut]))).toHaveLength(1);
  cuts.forEach(({ left }, at) => {
    if (left === undefined) return;
    const gone = new Set(cuts.slice(0, at + 1).map(String));
    expect(left).toBe(inCircles(graphOf(pairs.filter((pair) => !gone.has(String(pair))))));
  });
}

test('every circle of imports is found, with a shortest way around and cuts that end it', async () => {
  await checkPrograms((program) => {
    const eager = importGraph(program, (form) => form !== 'dynamic');
    const imports = projectImports(program.db);
    const found = loadCycles(imports);
    expect(found.map(({ files }) => files.join(' ')).sort()).toEqual(circles(eager));

    const isImport = ({ from, to, line }: Pick<CycleStep, 'from' | 'to' | 'line'>): boolean =>
      program.imports.some((one) => one.file === from && one.target === to && one.line === line);
    const cuts = circleCuts(program.db, found, imports);
    found.forEach(({ files, steps }, at) => {
      expect(steps.every(isImport)).toBe(true);
      expect(steps.map(({ to }) => to)).toEqual([...steps.slice(1), steps[0]!].map(({ from }) => from));
      expect(steps).toHaveLength(shortestCircle(eager, files));
      expect(cuts[at]!.every(isImport)).toBe(true);
      const inside = files.flatMap((from) =>
        [...(eager.get(from) ?? [])].filter((to) => files.includes(to)).map((to): Pair => [from, to]),
      );
      checkCuts(
        inside,
        cuts[at]!.map(({ from, to, left }) => Object.assign([from, to] as const, { left })),
      );
    });
  });
});

const graphs = fc
  .record({
    nodes: fc.integer({ min: 1, max: 12 }),
    edges: fc.array(fc.record({ source: fc.nat(99), target: fc.nat(99), weight: fc.integer({ min: 1, max: 9 }) }), {
      maxLength: 40,
    }),
  })
  .map(({ nodes, edges }) => {
    const all = edges.map((edge) => ({ ...edge, source: edge.source % nodes, target: edge.target % nodes }));
    const once = new Map(all.map((edge) => [`${edge.source},${edge.target}`, edge]));
    return { nodes, edges: [...once.values()].filter(({ source, target }) => source !== target) };
  });

test('the cuts of any graph leave no circle and are all needed', async () => {
  await fc.assert(
    fc.asyncProperty(graphs, async ({ nodes, edges }) => {
      const pairOf = ({ source, target }: { source: number; target: number }): Pair => [`${source}`, `${target}`];
      checkCuts(
        edges.map(pairOf),
        cutsOf(nodes, edges).map((cut) => Object.assign(pairOf(cut), { left: cut.left })),
      );
    }),
    { numRuns: RUNS * 5 },
  );
});

test('nodes that all lead to each other form one group, and groups come after those they lead to', async () => {
  await fc.assert(
    fc.asyncProperty(graphs, async ({ edges }) => {
      const graph = graphOf(edges.map(({ source, target }) => [`${source}`, `${target}`]));
      const groups = stronglyConnectedComponents(graph);
      const nodes = groups.flat();
      expect(new Set(nodes)).toEqual(new Set(edges.flatMap(({ source, target }) => [`${source}`, `${target}`])));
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
