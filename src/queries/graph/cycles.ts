import type { ScipDatabase } from '../../storage/db.js';
import { pathScope } from '../../storage/scip-documents.js';
import { projectImports, type FileImport } from '../../storage/file-imports.js';
import { classifyFile } from '../../domain/file-kind.js';
import { stronglyConnectedComponents } from '../../analysis/strongly-connected-components.js';
import { fileGraph } from '../../symbols/file-dep-graph.js';
import { sourceRole } from '../../analysis/source-roles.js';

export interface DependencyCycle {
  /**
   * `load`: loading any of the files runs all the others first, so one of them runs before what it needs is ready.
   * `deferred`: only type imports, `import()` or a `require()` in a function close it, which do nothing while modules load.
   * `use`: the files use each other's symbols, in a language whose imports do not say which file they mean.
   */
  kind: 'load' | 'deferred' | 'use';
  /** Every file that can reach all the others. */
  files: string[];
  /** The shortest way around, one import at a time. */
  steps: CycleStep[];
}

export interface CycleStep {
  from: string;
  to: string;
  /** Zero-based line of the import. */
  line?: number;
}

type FileGraph = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Files that depend on each other in a circle, those that matter while modules
 * load first, and then the largest. Tests count only with `includeTests`, and
 * like generated files and copies of other projects when `scope` names them.
 */
export function cycles(
  db: ScipDatabase,
  { scope, includeTests = false }: { scope?: string; includeTests?: boolean } = {},
): DependencyCycle[] {
  const inScope = pathScope(db, scope);
  const counts = (file: string): boolean => {
    const role = sourceRole(file, db.config.architecture);
    return role === null || (role === 'test' && includeTests) || (scope !== undefined && inScope(file));
  };
  const imports = projectImports(db).filter(({ file, target }) => target && counts(file) && counts(target));
  const load = loadCycles(imports);
  const found = new Set(load.flatMap(({ files }) => files));
  const lines = importLines(imports);
  const graph = new Map([...fileGraph(db)].filter(([file]) => counts(file)));
  const others = circles(graph)
    .filter((files) => !files.some((file) => found.has(file)) && !isModuleHierarchy(files))
    .map((files): DependencyCycle => {
      const steps = shortestLoop(graph, files, lines);
      return { kind: steps.every(({ line }) => line !== undefined) ? 'deferred' : 'use', files, steps };
    });
  return [...load, ...others.sort(bySize)].filter(({ files }) => files.some(inScope));
}

const EAGER: ReadonlySet<FileImport['form']> = new Set(['import', 'reexport', 'reexport-all', 'require']);

/** Cycles of imports that remain when the code is compiled and run while modules load. */
export function loadCycles(imports: readonly FileImport[]): DependencyCycle[] {
  const eager = imports.filter(({ form, typesOnly }) => !typesOnly && EAGER.has(form));
  const graph = importGraph(eager);
  const lines = importLines(eager);
  return circles(graph)
    .map((files): DependencyCycle => ({ kind: 'load', files, steps: shortestLoop(graph, files, lines) }))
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

function circles(graph: FileGraph): string[][] {
  return stronglyConnectedComponents(graph)
    .components.filter((files) => files.length > 1)
    .map((files) => files.sort());
}

function importLines(imports: readonly FileImport[]): ReadonlyMap<string, number> {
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
    return { from, to, line: lines.get(`${from}\n${to}`) };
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

/**
 * Rust modules and Python packages declare their children, and the children use
 * what the parent declares. That is how those languages nest modules.
 */
function isModuleHierarchy(files: readonly string[]): boolean {
  if (!files.every((file) => /\.(?:rs|py)$/.test(file))) return false;
  const kinds = files.map(classifyFile);
  if (kinds.some((kind) => kind !== 'source' && kind !== 'worker')) return true;
  const [first, second] = files as [string, string];
  return files.length === 2 && (isChild(first, second) || isChild(second, first));
}

const isChild = (child: string, parent: string): boolean => {
  const folder = parent.replace(/\.(?:rs|py)$/, '');
  return child.startsWith(`${folder}/`) || child === `${folder}_tests.rs`;
};
