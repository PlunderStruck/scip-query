import type { FileImport } from '../../storage/file-imports.js';
import { stronglyConnectedComponents } from '../../analysis/strongly-connected-components.js';

/** Files that import each other in a circle while modules load, so that one of them runs before what it needs is ready. */
export interface DependencyCycle {
  /** Every file that can reach all the others. */
  files: string[];
  /** The shortest way around, one import at a time. */
  steps: CycleStep[];
}

export interface CycleStep {
  from: string;
  to: string;
  /** Zero-based line of the import. */
  line: number;
}

type FileGraph = ReadonlyMap<string, ReadonlySet<string>>;

const EAGER: ReadonlySet<FileImport['form']> = new Set(['import', 'reexport', 'reexport-all', 'require']);

/** Imports that remain when the code is compiled and run while modules load. */
export const eagerImports = (imports: readonly FileImport[]): FileImport[] =>
  imports.filter(({ form, typesOnly }) => !typesOnly && EAGER.has(form));

/** The circles these imports close, largest first. */
export function loadCycles(imports: readonly FileImport[]): DependencyCycle[] {
  const eager = eagerImports(imports);
  const graph = importGraph(eager);
  const lines = importLines(eager);
  return stronglyConnectedComponents(graph)
    .filter((files) => files.length > 1)
    .map((files): DependencyCycle => ({ files: files.sort(), steps: shortestLoop(graph, files, lines) }))
    .sort(bySize);
}

export function importGraph(imports: readonly FileImport[]): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  for (const { file, target } of imports) {
    if (!target || target === file) continue;
    const targets = graph.get(file);
    if (targets) targets.add(target);
    else graph.set(file, new Set([target]));
  }
  return graph;
}

const bySize = (left: DependencyCycle, right: DependencyCycle): number =>
  right.files.length - left.files.length || left.files[0]!.localeCompare(right.files[0]!);

export function importLines(imports: readonly FileImport[]): ReadonlyMap<string, number> {
  const lines = new Map<string, number>();
  for (const { file, target, line } of imports) {
    const key = `${file}\n${target}`;
    if (!lines.has(key)) lines.set(key, line);
  }
  return lines;
}

/** Starting points tried in a large circle. Two files that import each other are found long before that. */
const MOST_STARTS = 300;

function shortestLoop(graph: FileGraph, files: readonly string[], lines: ReadonlyMap<string, number>): CycleStep[] {
  const members = new Set(files);
  let best: string[] | undefined;
  for (const start of files.slice(0, MOST_STARTS)) {
    const loop = loopFrom(graph, start, members, best?.length ?? Infinity);
    if (loop) best = loop;
    if (loop?.length === 2) break;
  }
  if (!best) throw new Error(`No way around the circle through ${files[0]}.`);
  return best.map((from, index, { length }) => {
    const to = best[(index + 1) % length]!;
    return { from, to, line: lines.get(`${from}\n${to}`)! };
  });
}

/** The files on the shortest way from `start` back to it, if there are fewer than `limit`. */
function loopFrom(graph: FileGraph, start: string, members: ReadonlySet<string>, limit: number): string[] | null {
  const cameFrom = new Map<string, string>();
  let edge = [start];
  for (let length = 1; edge.length > 0 && length < limit; length++) {
    const next: string[] = [];
    for (const file of edge)
      for (const target of graph.get(file) ?? []) {
        if (target === start) return pathTo(file, start, cameFrom);
        if (!members.has(target) || cameFrom.has(target)) continue;
        cameFrom.set(target, file);
        next.push(target);
      }
    edge = next;
  }
  return null;
}

function pathTo(file: string, start: string, cameFrom: ReadonlyMap<string, string>): string[] {
  const path = [file];
  while (path[0] !== start) path.unshift(cameFrom.get(path[0]!)!);
  return path;
}
