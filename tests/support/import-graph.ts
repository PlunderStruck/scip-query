import type { Program } from './program.js';

export type Graph = ReadonlyMap<string, ReadonlySet<string>>;

export function importGraph(program: Program, isEager: (form: string) => boolean = () => true): Graph {
  const graph = new Map<string, Set<string>>();
  for (const { file, target, form } of program.imports)
    if (isEager(form)) graph.set(file, (graph.get(file) ?? new Set()).add(target));
  return graph;
}

/** Every file that a file leads to, itself only when a way comes back to it. */
export function reachable(graph: Graph, start: string): Set<string> {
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
