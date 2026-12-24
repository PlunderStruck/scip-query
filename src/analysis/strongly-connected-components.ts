/** Nodes of a directed graph that can all reach each other. */

/** The groups, each after those it leads to. */
export function stronglyConnectedComponents<Node>(graph: ReadonlyMap<Node, ReadonlySet<Node>>): Node[][] {
  const numbers = new Map<Node, number>();
  const numberOf = (node: Node): number => {
    const known = numbers.get(node) ?? numbers.size;
    numbers.set(node, known);
    return known;
  };
  const edges = [...graph].flatMap(([node, targets]) => {
    const source = numberOf(node);
    return [...targets].map((target) => ({ source, target: numberOf(target) }));
  });
  const components: Node[][] = [];
  const componentOf = componentNumbers(numbers.size, edges);
  for (const [node, number] of numbers) (components[componentOf[number]!] ??= []).push(node);
  return components;
}

/** The same for nodes numbered from zero: the number of the group of each. */
export function componentNumbers(
  nodes: number,
  edges: readonly { source: number; target: number }[],
): Readonly<Int32Array> {
  const starts = new Int32Array(nodes + 1);
  for (const { source } of edges) starts[source + 1]! += 1;
  for (let node = 0; node < nodes; node++) starts[node + 1]! += starts[node]!;
  const targets = new Int32Array(edges.length);
  const filled = starts.slice();
  for (const { source, target } of edges) targets[filled[source]!++] = target;
  const search = new Search(nodes, starts, targets);
  for (let node = 0; node < nodes; node++) search.from(node);
  return search.component;
}

/** Tarjan's algorithm without recursion, which a long chain of files would overflow. */
class Search {
  /** -1 as long as the group of a node is not complete. */
  readonly component: Int32Array;
  #components = 0;
  #visits = 0;
  /** When a node was visited, from 1. */
  readonly #reached: Int32Array;
  /** The earliest visit of an open node it leads to. */
  readonly #low: Int32Array;
  /** The next edge of each node to follow. */
  readonly #next: Int32Array;
  readonly #open: number[] = [];

  constructor(
    nodes: number,
    /** Where the targets of each node begin. */
    private readonly starts: Int32Array,
    private readonly targets: Int32Array,
  ) {
    this.component = new Int32Array(nodes).fill(-1);
    this.#reached = new Int32Array(nodes);
    this.#low = new Int32Array(nodes);
    this.#next = starts.slice();
  }

  from(start: number): void {
    if (this.#reached[start]) return;
    const way = [this.#enter(start)];
    while (way.length > 0) {
      const node = way.at(-1)!;
      const target = this.#firstUnseen(node);
      if (target !== -1) way.push(this.#enter(target));
      else {
        way.pop();
        this.#leave(node, way.at(-1));
      }
    }
  }

  #enter(node: number): number {
    this.#reached[node] = this.#low[node] = ++this.#visits;
    this.#open.push(node);
    return node;
  }

  #firstUnseen(node: number): number {
    while (this.#next[node]! < this.starts[node + 1]!) {
      const target = this.targets[this.#next[node]!++]!;
      if (!this.#reached[target]) return target;
      if (this.component[target] === -1) this.#lower(node, this.#reached[target]!);
    }
    return -1;
  }

  #leave(node: number, parent: number | undefined): void {
    if (parent !== undefined) this.#lower(parent, this.#low[node]!);
    if (this.#low[node] !== this.#reached[node]) return;
    const from = this.#open.lastIndexOf(node);
    for (const member of this.#open.splice(from)) this.component[member] = this.#components;
    this.#components += 1;
  }

  #lower(node: number, visit: number): void {
    if (visit < this.#low[node]!) this.#low[node] = visit;
  }
}
