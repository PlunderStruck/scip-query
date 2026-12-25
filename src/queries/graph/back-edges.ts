/** Which edges to take out of a graph so that no circle is left, and an order of its nodes that needs few of them. */

export interface Edge {
  source: number;
  target: number;
  /** How much hangs on it. */
  weight: number;
}

/** Edges whose removal leaves no circle. Each of them closes one with those that stay. */
export function closingEdges<Kind extends Edge>(nodes: number, edges: readonly Kind[]): Kind[] {
  const place = orderWithFewBackEdges(nodes, edges);
  const leadsOn = ({ source, target }: Edge): boolean => place[source]! < place[target]!;
  const targets = Array.from({ length: nodes }, (): number[] => []);
  for (const { source, target } of edges.filter(leadsOn)) targets[source]!.push(target);
  // What the order put aside can stay as long as it closes no circle, that on which the most hangs first.
  const aside = edges.filter((edge) => !leadsOn(edge)).sort((left, right) => right.weight - left.weight);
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
export function orderWithFewBackEdges(nodes: number, edges: readonly Edge[]): number[] {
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

/** Whether a node can be reached from another. */
export function leads(targets: readonly (readonly number[])[], from: number, to: number): boolean {
  const seen = new Set([from]);
  for (const node of seen) {
    if (node === to) return true;
    for (const target of targets[node]!) seen.add(target);
  }
  return false;
}
