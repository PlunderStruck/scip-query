/** Everything some nodes of a graph lead to, themselves included. */
export function reach(graph: ReadonlyMap<string, readonly string[]>, from: Iterable<string>): Set<string> {
  const seen = new Set(from);
  const queue = [...seen];
  for (let file = queue.pop(); file !== undefined; file = queue.pop())
    for (const next of graph.get(file) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  return seen;
}
