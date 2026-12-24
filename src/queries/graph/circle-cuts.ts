/** Which imports to take out so that files no longer import each other in a circle. */
import { componentNumbers } from '../../analysis/strongly-connected-components.js';
import type { ScipDatabase } from '../../storage/db.js';
import type { FileImport } from '../../storage/file-imports.js';
import { nameInFile } from '../../symbols/symbol-parser.js';
import { eagerImports, importGraph, importLines, type DependencyCycle } from './cycles.js';

export interface CircleCut {
  from: string;
  to: string;
  /** Line of the import, zero-based as in the index. A finding counts it from one, like its places. */
  line: number;
  /** What it brings of the file it names, without types, and nothing when that file only passes things on. */
  names: string[];
  /** For the first cuts: how many files are still in a circle when it and those before it are gone. */
  left?: number;
}

/** Cuts whose effect is worked out one after the other. */
const FIRST = 5;

/**
 * Imports of each circle whose removal leaves none, and of which none can stay. Those that free the most files come
 * first, and of two alike the one that brings fewer names.
 */
export function circleCuts(
  db: ScipDatabase,
  circles: readonly DependencyCycle[],
  imports: readonly FileImport[],
): CircleCut[][] {
  const eager = eagerImports(imports);
  const graph = importGraph(eager);
  const lines = importLines(eager);
  const names = namesBetween(
    db,
    circles.flatMap(({ files }) => files),
  );
  return circles.map(({ files }) => {
    const numbers = new Map(files.map((file, number) => [file, number]));
    const edges = files.flatMap((from, source) =>
      [...(graph.get(from) ?? [])].flatMap((to): Edge[] => {
        const target = numbers.get(to);
        return target === undefined ? [] : [{ source, target, weight: names.get(`${from}\n${to}`)?.length ?? 1 }];
      }),
    );
    return cutsOf(files.length, edges).map(({ source, target, left }) => {
      const [from, to] = [files[source]!, files[target]!];
      const key = `${from}\n${to}`;
      return { from, to, line: lines.get(key)!, names: names.get(key) ?? [], ...(left === undefined ? {} : { left }) };
    });
  });
}

/** What files bring from each other for when they run, by `from\nto`. */
function namesBetween(db: ScipDatabase, files: readonly string[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const { user, owner, symbol } of db.all<{ user: string; owner: string; symbol: string }>(
    `WITH circle AS MATERIALIZED (SELECT d.id, d.relative_path AS path FROM json_each(?) f JOIN documents d ON d.relative_path = f.value)
     SELECT DISTINCT user.path AS user, owner.path AS owner, g.symbol
       FROM circle user
       CROSS JOIN chunks c ON c.document_id = user.id
       CROSS JOIN mentions m ON m.chunk_id = c.id AND m.role != 1
       CROSS JOIN defn_enclosing_ranges r ON r.symbol_id = m.symbol_id AND r.document_id != user.id
       CROSS JOIN circle owner ON owner.id = r.document_id
       CROSS JOIN global_symbols g ON g.id = m.symbol_id AND g.enclosing_symbol IS NULL
      WHERE g.symbol NOT LIKE '%/' AND ifnull(g.documentation, '') NOT LIKE ? AND ifnull(g.documentation, '') NOT LIKE ?`,
    JSON.stringify(files),
    // Types are gone when the code runs.
    '```ts\ninterface %',
    '```ts\ntype %',
  )) {
    const name = nameInFile(symbol).replace(/\(\)$/, '');
    if (name.includes('.')) continue;
    const key = `${user}\n${owner}`;
    const names = found.get(key);
    if (names) names.push(name);
    else found.set(key, [name]);
  }
  for (const names of found.values()) names.sort();
  return found;
}

interface Edge {
  source: number;
  target: number;
  /** How much hangs on it. */
  weight: number;
}

interface Cut extends Edge {
  left?: number;
}

/** Edges whose removal leaves no circle. None of them can stay. */
export function cutsOf(nodes: number, edges: readonly Edge[]): Cut[] {
  const all = [closingEdges(nodes, edges), closingEdges(nodes, edges, () => 1)];
  const rest = all.reduce((best, one) => (one.length < best.length ? one : best));
  rest.sort((left, right) => left.weight - right.weight);
  const first: Cut[] = [];
  let present = [...edges];
  while (first.length < FIRST && rest.length > 0) {
    let best: { cut: Edge; left: number } | undefined;
    // They come with the lightest first, which wins when two free the same number.
    for (const cut of rest) {
      const without = present.filter((edge) => edge !== cut);
      const left = nodesInCircles(nodes, without);
      if (!best || left < best.left) best = { cut, left };
    }
    const { cut, left } = best!;
    first.push({ ...cut, left });
    rest.splice(rest.indexOf(cut), 1);
    present = present.filter((edge) => edge !== cut);
  }
  return [...first, ...rest];
}

/** Edges that each close a circle with those that stay. */
function closingEdges(nodes: number, edges: readonly Edge[], weight = (edge: Edge) => edge.weight): Edge[] {
  const place = orderWithFewBackEdges(
    nodes,
    edges.map((edge) => ({ ...edge, weight: weight(edge) })),
  );
  const leadsOn = ({ source, target }: Edge): boolean => place[source]! < place[target]!;
  const targets = Array.from({ length: nodes }, (): number[] => []);
  for (const { source, target } of edges.filter(leadsOn)) targets[source]!.push(target);
  // What the order put aside can stay as long as it closes no circle, that on which the most hangs first.
  const aside = edges.filter((edge) => !leadsOn(edge)).sort((left, right) => weight(right) - weight(left));
  return aside.filter(({ source, target }) => {
    if (leads(targets, target, source)) return true;
    targets[source]!.push(target);
    return false;
  });
}

/**
 * Puts nodes in an order in which most edges lead forward, after Eades, Lin and Smyth: what only leads on comes first,
 * what leads nowhere last, and in between whatever gives the most compared with what it takes.
 */
function orderWithFewBackEdges(nodes: number, edges: readonly Edge[]): number[] {
  const out = Array.from({ length: nodes }, (): Edge[] => []);
  const into = Array.from({ length: nodes }, (): Edge[] => []);
  const [given, taken] = [new Array<number>(nodes).fill(0), new Array<number>(nodes).fill(0)];
  for (const edge of edges) {
    out[edge.source]!.push(edge);
    into[edge.target]!.push(edge);
    given[edge.source]! += edge.weight;
    taken[edge.target]! += edge.weight;
  }
  const place = new Array<number>(nodes).fill(-1);
  let [front, end] = [0, nodes - 1];
  const remaining = new Set(place.keys());
  const gain = (node: number): number => given[node]! - taken[node]!;
  while (remaining.size > 0) {
    const all = [...remaining];
    const last = all.find((node) => given[node] === 0);
    const next = last ?? all.reduce((best, node) => (gain(node) > gain(best) ? node : best));
    place[next] = last === undefined ? front++ : end--;
    remaining.delete(next);
    for (const { target, weight } of out[next]!) taken[target]! -= weight;
    for (const { source, weight } of into[next]!) given[source]! -= weight;
  }
  return place;
}

function leads(targets: readonly (readonly number[])[], from: number, to: number): boolean {
  const seen = new Set([from]);
  for (const node of seen) {
    if (node === to) return true;
    for (const target of targets[node]!) seen.add(target);
  }
  return false;
}

/** How many nodes share a circle with another. */
function nodesInCircles(nodes: number, edges: readonly Edge[]): number {
  const sizes = new Int32Array(nodes);
  for (const component of componentNumbers(nodes, edges)) sizes[component]! += 1;
  return sizes.reduce((sum, size) => sum + (size > 1 ? size : 0), 0);
}
