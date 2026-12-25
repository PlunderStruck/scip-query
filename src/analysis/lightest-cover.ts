/**
 * The cheapest way to break up pairs by taking one of each away.
 *
 * Pairs say what comes before what, so with (a, b) and (b, c) there is also (a, c). Then the cheapest choice weighs as
 * much as the most that flows from each first to each second, through what every one of them weighs (Dilworth, Kőnig).
 */
export interface Pair {
  first: number;
  second: number;
}

export interface Cover {
  weight: number;
  nodes: number[];
}

/** Null when it weighs `limit` or more. The pairs may come in several lists. */
export function lightestCover(
  weights: Float64Array,
  lists: readonly (readonly Pair[])[],
  limit = Infinity,
): Cover | null {
  if (leastWeight(weights, lists) >= limit) return null;
  const flow = new PairFlow(weights, lists.flat());
  while (flow.spread()) {
    flow.fill();
    if (flow.amount >= limit) return null;
  }
  return { weight: flow.amount, nodes: flow.cover() };
}

/** Whatever is taken away weighs at least this much: each pair takes from both what the lighter one has left. */
function leastWeight(weights: Float64Array, lists: readonly (readonly Pair[])[]): number {
  const left = weights.slice();
  let least = 0;
  for (const pairs of lists)
    for (const { first, second } of pairs) {
      const both = Math.min(left[first]!, left[second]!);
      if (both === 0) continue;
      left[first]! -= both;
      left[second]! -= both;
      least += both;
    }
  return least;
}

/** One side of the pairs. */
class Side {
  readonly nodes: number[] = [];
  /** The pairs of each node. */
  readonly pairs: number[][] = [];
  /** What each node can still take. */
  readonly room: number[] = [];
  /** Steps from a first node with room, or -1 where nothing gets. */
  level: Int32Array = new Int32Array();
  readonly #numbers = new Map<number, number>();

  constructor(private readonly weights: Float64Array) {}

  add(node: number, pair: number): number {
    let number = this.#numbers.get(node);
    if (number === undefined) {
      number = this.nodes.length;
      this.#numbers.set(node, number);
      this.nodes.push(node);
      this.pairs.push([]);
      this.room.push(this.weights[node]!);
    }
    this.pairs[number]!.push(pair);
    return number;
  }

  reset(): void {
    this.level = new Int32Array(this.nodes.length).fill(-1);
  }
}

/** What flows through pairs, after Dinic. */
class PairFlow {
  amount = 0;
  readonly #firsts: Side;
  readonly #seconds: Side;
  readonly #first: number[] = [];
  readonly #second: number[] = [];
  readonly #flow: Float64Array;
  /** The next pair of each node to try. */
  #next: [firsts: Int32Array, seconds: Int32Array] = [new Int32Array(), new Int32Array()];

  constructor(weights: Float64Array, pairs: readonly Pair[]) {
    this.#firsts = new Side(weights);
    this.#seconds = new Side(weights);
    pairs.forEach(({ first, second }, pair) => {
      this.#first.push(this.#firsts.add(first, pair));
      this.#second.push(this.#seconds.add(second, pair));
    });
    this.#flow = new Float64Array(pairs.length);
  }

  /** Numbers the nodes by the steps it takes to get there. False when no second node with room is within reach. */
  spread(): boolean {
    const [firsts, seconds] = [this.#firsts, this.#seconds];
    firsts.reset();
    seconds.reset();
    const waiting = [...firsts.nodes.keys()].filter((node) => firsts.room[node]! > 0);
    for (const node of waiting) firsts.level[node] = 0;
    let arrives = false;
    for (const node of waiting)
      for (const pair of firsts.pairs[node]!) {
        const second = this.#second[pair]!;
        if (seconds.level[second]! >= 0) continue;
        seconds.level[second] = firsts.level[node]! + 1;
        arrives ||= seconds.room[second]! > 0;
        for (const back of this.#backFrom(second)) {
          firsts.level[back] = seconds.level[second]! + 1;
          waiting.push(back);
        }
      }
    this.#next = [new Int32Array(firsts.nodes.length), new Int32Array(seconds.nodes.length)];
    return arrives;
  }

  /** First nodes nothing got to yet that send something to a second one, which could go elsewhere. */
  *#backFrom(second: number): Generator<number> {
    for (const pair of this.#seconds.pairs[second]!) {
      const first = this.#first[pair]!;
      if (this.#flow[pair]! > 0 && this.#firsts.level[first]! < 0) yield first;
    }
  }

  /** Sends on whatever the shortest ways take. */
  fill(): void {
    const { nodes, room } = this.#firsts;
    for (const node of nodes.keys())
      for (let sent = -1; room[node]! > 0 && sent !== 0; room[node]! -= sent) {
        sent = this.#send(node, room[node]!);
        this.amount += sent;
      }
  }

  #send(first: number, most: number): number {
    const own = this.#firsts.pairs[first]!;
    const next = this.#next[0];
    for (; next[first]! < own.length; next[first]! += 1) {
      const pair = own[next[first]!]!;
      const second = this.#second[pair]!;
      if (this.#seconds.level[second] !== this.#firsts.level[first]! + 1) continue;
      const sent = this.#arrive(second, most);
      if (sent === 0) continue;
      this.#flow[pair]! += sent;
      return sent;
    }
    return 0;
  }

  #arrive(second: number, most: number): number {
    const { room, level, pairs } = this.#seconds;
    if (room[second]! > 0) {
      const taken = Math.min(most, room[second]!);
      room[second]! -= taken;
      return taken;
    }
    const next = this.#next[1];
    for (; next[second]! < pairs[second]!.length; next[second]! += 1) {
      const pair = pairs[second]![next[second]!]!;
      const first = this.#first[pair]!;
      if (this.#flow[pair]! === 0 || this.#firsts.level[first] !== level[second]! + 1) continue;
      const sent = this.#send(first, Math.min(most, this.#flow[pair]!));
      if (sent === 0) continue;
      this.#flow[pair]! -= sent;
      return sent;
    }
    return 0;
  }

  /** Once nothing more flows: first nodes nothing gets to, and second ones that something does. */
  cover(): number[] {
    const [firsts, seconds] = [this.#firsts, this.#seconds];
    return [
      ...firsts.nodes.filter((_, node) => firsts.level[node]! < 0),
      ...seconds.nodes.filter((_, node) => seconds.level[node]! >= 0),
    ];
  }
}
