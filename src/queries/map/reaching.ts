import { componentNumbers } from '../../analysis/strongly-connected-components.js';

/** Starts followed at the same time, one for each bit of a number. */
const AT_ONCE = 32;

/** How many files each of some files leads to, itself left out. */
export function filesBehind(graph: ReadonlyMap<string, ReadonlySet<string>>, starts: readonly string[]): number[] {
  const numbers = new Map<string, number>();
  const numberOf = (file: string): number => {
    const known = numbers.get(file) ?? numbers.size;
    numbers.set(file, known);
    return known;
  };
  const edges = [...graph].flatMap(([file, targets]) => {
    const source = numberOf(file);
    return [...targets].map((target) => ({ source, target: numberOf(target) }));
  });
  const from = starts.map(numberOf);
  // Files that lead to each other lead to the same files.
  const circleOf = componentNumbers(numbers.size, edges);
  const sizes = new Int32Array(numbers.size);
  for (const circle of circleOf) sizes[circle]! += 1;
  // A circle has a higher number than those it leads to, so that everything about it is known when it passes that on.
  const onwards = edges
    .map(({ source, target }) => ({ source: circleOf[source]!, target: circleOf[target]! }))
    .filter(({ source, target }) => source !== target)
    .sort((left, right) => right.source - left.source);
  const behind = new Array<number>(starts.length).fill(-1);
  for (let first = 0; first < starts.length; first += AT_ONCE) {
    const reachedBy = new Int32Array(numbers.size);
    from.slice(first, first + AT_ONCE).forEach((file, bit) => (reachedBy[circleOf[file]!]! |= 1 << bit));
    for (const { source, target } of onwards) reachedBy[target]! |= reachedBy[source]!;
    reachedBy.forEach((bits, circle) => {
      for (let rest = bits; rest !== 0; rest &= rest - 1)
        behind[first + 31 - Math.clz32(rest & -rest)]! += sizes[circle]!;
    });
  }
  return behind;
}
