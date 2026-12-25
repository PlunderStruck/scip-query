/** Puts files in an order in which each needs only those before it, and tells which code has to move for that. */
import { lightestCover, type Cover, type Pair } from '../../analysis/lightest-cover.js';
import { orderWithFewBackEdges } from './back-edges.js';

/** Code that can only move as a whole. */
export interface CodeUnit {
  /** Number of the file it is in. */
  file: number;
  /** What it takes to move it. */
  weight: number;
}

/** Weight of code that has to stay where it is. */
export const STAYS = 1e9;

export interface FileOrder {
  /** Numbers of the files, first those that need no other. */
  files: number[];
  /** Units that then have no place in their file. */
  moved: number[];
}

/** Pairs of code looked at before the best order so far has to do. Keeps the search below a second. */
const MOST_PAIRS = 10_000_000;

/**
 * The order in which the least has to move, as far as moving one file at a time finds it. `needs` has the units that
 * each unit needs, and no unit may need itself in a roundabout way.
 */
export function orderFiles(
  files: number,
  units: readonly CodeUnit[],
  needs: readonly (readonly number[])[],
): FileOrder {
  const search = new OrderSearch(files, units, needs);
  const [first, ...others] = search.starts().map((start) => search.improve(start));
  const { order, cover } = others.reduce((best, one) => (one.cover.weight < best.cover.weight ? one : best), first!);
  return { files: [...order], moved: cover.nodes };
}

interface Attempt {
  order: readonly number[];
  cover: Cover;
}

class OrderSearch {
  readonly #weights: Float64Array;
  /**
   * For the files `a` and `b` at `a * files + b`: units of `a` with those of `b` they lead to. Two of one file are there
   * when the way from one to the other leaves it, because then they cannot both stay in any order.
   */
  readonly #between: (Pair[] | undefined)[];
  #looked = 0;

  constructor(
    private readonly files: number,
    units: readonly CodeUnit[],
    needs: readonly (readonly number[])[],
  ) {
    this.#weights = Float64Array.from(units, ({ weight }) => weight);
    this.#between = new Array<Pair[] | undefined>(files * files);
    const all = leadsTo(needs);
    const isIn = (file: number) => (unit: number) => units[unit]!.file === file;
    const add = (file: number, first: number, second: number): void => {
      (this.#between[file * files + units[second]!.file] ??= []).push({ first, second });
    };
    const returning = new Array<Set<number>>(units.length);
    for (const first of needsFirst(needs)) {
      const { file } = units[first]!;
      const isOwn = isIn(file);
      for (const second of all[first]!) if (!isOwn(second)) add(file, first, second);
      const back = needs[first]!.flatMap((need) =>
        isOwn(need) ? [...returning[need]!] : [...all[need]!].filter((unit) => isOwn(unit)),
      );
      returning[first] = new Set(back);
      for (const second of returning[first]!) add(file, first, second);
    }
  }

  /** What has to move when the files stand like this, or null when that is no less than `limit`. */
  #cost(order: readonly number[], limit = Infinity): Cover | null {
    const lists: Pair[][] = [];
    for (const [at, low] of order.entries())
      for (let above = at; above < order.length; above++) {
        const pairs = this.#between[low * this.files + order[above]!];
        if (pairs) lists.push(pairs);
      }
    this.#looked += lists.reduce((sum, { length }) => sum + length, order.length);
    return lightestCover(this.#weights, lists, limit);
  }

  /** Orders that do well when each two files are looked at alone. */
  starts(): number[][] {
    const wrong = this.#between.map((pairs) => (pairs ? lightestCover(this.#weights, [pairs])!.weight : 0));
    return [(weight: number) => weight, Math.sqrt].map((scale) => {
      const edges = wrong.flatMap((weight, at) =>
        weight > 0 && at % (this.files + 1) !== 0
          ? [
              {
                source: Math.floor(at / this.files),
                target: at % this.files,
                weight: weight >= STAYS ? weight : scale(weight),
              },
            ]
          : [],
      );
      const place = orderWithFewBackEdges(this.files, edges);
      return [...place.keys()].sort((left, right) => place[right]! - place[left]!);
    });
  }

  /** Puts one file after the other where it does best, until none has a better place. */
  improve(start: readonly number[]): Attempt {
    let best: Attempt = { order: start, cover: this.#cost(start)! };
    for (let before = Infinity; best.cover.weight < before; ) {
      before = best.cover.weight;
      for (const file of start) best = this.#placed(file, best);
    }
    return best;
  }

  #placed(file: number, best: Attempt): Attempt {
    const others = best.order.filter((one) => one !== file);
    let found = best;
    for (let at = 0; at <= others.length && this.#looked < MOST_PAIRS && found.cover.weight > 0; at++) {
      if (best.order[at] === file) continue;
      const order = [...others.slice(0, at), file, ...others.slice(at)];
      const cover = this.#cost(order, found.cover.weight);
      if (cover) found = { order, cover };
    }
    return found;
  }
}

/** For each node all that it leads to. The graph has no circle. */
function leadsTo(needs: readonly (readonly number[])[]): Set<number>[] {
  const all = new Array<Set<number>>(needs.length);
  for (const node of needsFirst(needs)) {
    const own = new Set<number>();
    for (const need of needs[node]!) {
      own.add(need);
      for (const further of all[need]!) own.add(further);
    }
    all[node] = own;
  }
  return all;
}

/** The nodes of a graph without a circle, each after all it needs. */
export function needsFirst(needs: readonly (readonly number[])[]): number[] {
  const missing = needs.map(({ length }) => length);
  const users = needs.map((): number[] => []);
  needs.forEach((all, node) => {
    for (const need of all) users[need]!.push(node);
  });
  const ready = [...missing.keys()].filter((node) => missing[node] === 0);
  for (const node of ready) for (const user of users[node]!) if ((missing[user]! -= 1) === 0) ready.push(user);
  return ready;
}
