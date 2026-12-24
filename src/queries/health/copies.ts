import { join } from 'node:path';
import { runEngineOnFiles } from '../../platform/engine.js';
import type { ScipDatabase } from '../../storage/db.js';
import { sketchedFunctions, type FunctionRow, type SketchedFunction } from '../../storage/function-rows.js';

/** Shorter bodies are alike by chance. */
export const LEAST_COPIED_TOKENS = 50;
/** From here on two functions are near-copies: read next to each other, they are plainly the same code edited. */
export const NEAR_COPY = 0.8;

/** A function that resembles another one. */
export interface Copy {
  row: FunctionRow;
  /**
   * Share of the tokens of both bodies that are the same and in the same
   * order, from 0 to 1. Names a function declares itself do not count as
   * different, and every separate stretch costs two tokens.
   */
  alike: number;
}

/** Functions compared with the one most of them resemble. */
export interface CopyGroup {
  first: FunctionRow;
  copies: Copy[];
}

/** All near-copies in the files that count, those that repeat most code first. */
export function copyGroups(db: ScipDatabase, covers: (file: string) => boolean, least: number): CopyGroup[] {
  const sameShape = new Map<number, SketchedFunction[]>();
  for (const row of sketchedFunctions(db, LEAST_COPIED_TOKENS, Number.MAX_SAFE_INTEGER)) {
    if (!covers(row.file)) continue;
    const group = sameShape.get(row.shape);
    if (group) group.push(row);
    else sameShape.set(row.shape, [row]);
  }
  const distinct = [...sameShape.values()].map(([row]) => row!);
  const pairs = likelyPairs(distinct, least);
  const neighbours = new Map<SketchedFunction, Copy[]>(distinct.map((row) => [row, []]));
  alikeness(db, pairs).forEach((alike, at) => {
    if (alike < least) return;
    const [one, other] = pairs[at]!;
    neighbours.get(one)!.push({ row: other, alike });
    neighbours.get(other)!.push({ row: one, alike });
  });
  const taken = new Set<FunctionRow>();
  const groups: CopyGroup[] = [];
  for (const [first, near] of [...neighbours].sort(([, left], [, right]) => right.length - left.length)) {
    if (taken.has(first)) continue;
    const copies = [{ row: first, alike: 1 }, ...near.filter(({ row }) => !taken.has(row))]
      .sort((left, right) => right.alike - left.alike)
      .flatMap(({ row, alike }) => {
        taken.add(row);
        return sameShape.get(row.shape)!.map((same) => ({ row: same as FunctionRow, alike }));
      })
      .filter(({ row }) => row !== first);
    if (copies.length > 0) groups.push({ first, copies });
  }
  return outermost(groups, ({ first, copies }) => [first, ...copies.map(({ row }) => row)]).sort(
    (left, right) => repeatedTokens(right) - repeatedTokens(left),
  );
}

export const repeatedTokens = ({ copies }: CopyGroup): number =>
  Math.round(copies.reduce((sum, { row, alike }) => sum + row.tokens * alike, 0));

/** For each function the others most like it, closest first. */
export function closestCopies(
  db: ScipDatabase,
  targets: readonly FunctionRow[],
  covers: (file: string) => boolean,
  least: number,
): Copy[][] {
  if (targets.length === 0) return [];
  const sizes = targets.map(({ tokens }) => tokens);
  const all = sketchedFunctions(db, Math.min(...sizes) * mostUneven(least), Math.max(...sizes) / mostUneven(least));
  const others = all.filter(({ file }) => covers(file));
  const found: Copy[][] = targets.map(() => []);
  const pairs: [FunctionRow, FunctionRow][] = [];
  const owners: number[] = [];
  targets.forEach((target, at) => {
    const own = all.find(({ id }) => id === target.id);
    if (!own) return;
    const likely = others
      .filter((row) => row.id !== own.id && comparable(own, row, least))
      .map((row) => ({ row, agreement: agreement(own, row) }))
      .filter((candidate) => candidate.agreement >= leastAgreement(least))
      .sort((left, right) => right.agreement - left.agreement)
      .slice(0, MOST_COMPARED);
    for (const { row } of likely) {
      pairs.push([own, row]);
      owners.push(at);
    }
  });
  alikeness(db, pairs).forEach((alike, at) => {
    if (alike >= least) found[owners[at]!]!.push({ row: pairs[at]![1], alike });
  });
  return found.map((copies) => copies.sort((left, right) => right.alike - left.alike));
}

/** Functions compared with one other. Each comparison takes well under a millisecond. */
const MOST_COMPARED = 200;

/** The share of tokens each pair has in common, measured on the source. */
export function alikeness(db: ScipDatabase, pairs: readonly (readonly [FunctionRow, FunctionRow])[]): number[] {
  const places = new Map<number, number>();
  const functions: string[] = [];
  const placeOf = ({ id, startLine, startColumn, file }: FunctionRow): number => {
    let place = places.get(id);
    if (place === undefined) {
      places.set(id, (place = functions.length));
      functions.push(`${startLine} ${startColumn} ${file}`);
    }
    return place;
  };
  const different = pairs.filter(([one, other]) => one.shape !== other.shape);
  const lines = different.map(([one, other]) => `${placeOf(one)} ${placeOf(other)}`);
  if (lines.length === 0) return pairs.map(() => 1);
  const output = runEngineOnFiles(
    [
      ['functions', functions.join('\n')],
      ['pairs', lines.join('\n')],
    ],
    (folder) => ['compare', db.config.projectRoot, join(folder, 'functions'), join(folder, 'pairs')],
  );
  const shared = (JSON.parse(output) as number[]).values();
  return pairs.map(([one, other]) =>
    one.shape === other.shape ? 1 : (2 * shared.next().value!) / (one.tokens + other.tokens),
  );
}

/** Leaves out what repeats only because larger functions around it do. */
export function outermost<Group>(
  groups: readonly Group[],
  functionsOf: (group: Group) => readonly FunctionRow[],
): Group[] {
  const byFile = new Map<string, { row: FunctionRow; group: Group }[]>();
  for (const group of groups)
    for (const row of functionsOf(group)) {
      const known = byFile.get(row.file);
      if (known) known.push({ row, group });
      else byFile.set(row.file, [{ row, group }]);
    }
  return groups.filter((group) => {
    let around: Group[] | undefined;
    for (const row of functionsOf(group)) {
      const here = byFile.get(row.file)!.flatMap((outer) => (encloses(outer.row, row) ? outer.group : []));
      around = around ? around.filter((outer) => here.includes(outer)) : here;
      if (around.length === 0) return true;
    }
    return false;
  });
}

const encloses = (outer: FunctionRow, inner: FunctionRow): boolean =>
  outer !== inner &&
  outer.file === inner.file &&
  (outer.startLine < inner.startLine ||
    (outer.startLine === inner.startLine && outer.startColumn <= inner.startColumn)) &&
  (outer.endLine > inner.endLine || (outer.endLine === inner.endLine && outer.endColumn >= inner.endColumn));

const BINS = 32;
const EMPTY = 0xffffffff;
/** Functions that agree on three bins at one of these distances get compared. */
const SECOND = 7;
const THIRD = 13;
/** Of more functions than this that agree on the same bins, only the first are compared with all others. */
const CROWD = 400;

/** Pairs whose sketches say they may be at least so much alike. Two of a hundred thousand functions rarely are. */
function likelyPairs(functions: readonly SketchedFunction[], least: number): [SketchedFunction, SketchedFunction][] {
  const pairs: [SketchedFunction, SketchedFunction][] = [];
  const seen = new Set<number>();
  for (let bin = 0; bin < BINS; bin++) {
    const agreeing = new Map<string, number[]>();
    functions.forEach(({ sketch }, at) => {
      const [one, two, three] = [sketch[bin]!, sketch[(bin + SECOND) % BINS]!, sketch[(bin + THIRD) % BINS]!];
      if (one === EMPTY || two === EMPTY || three === EMPTY) return;
      const key = `${one} ${two} ${three}`;
      const group = agreeing.get(key);
      if (group) group.push(at);
      else agreeing.set(key, [at]);
    });
    for (const group of agreeing.values()) {
      const leaders = group.length > CROWD ? CROWD / 4 : group.length;
      for (let left = 0; left < leaders; left++)
        for (let right = left + 1; right < group.length; right++) {
          const pair = group[left]! * functions.length + group[right]!;
          if (seen.has(pair)) continue;
          seen.add(pair);
          const [one, other] = [functions[group[left]!]!, functions[group[right]!]!];
          if (comparable(one, other, least) && agreement(one, other) >= leastAgreement(least)) pairs.push([one, other]);
        }
    }
  }
  return pairs;
}

/** Functions of too different size cannot be that much alike, and a function always resembles one inside it. */
const comparable = (one: FunctionRow, other: FunctionRow, least: number): boolean =>
  Math.min(one.tokens, other.tokens) >= Math.max(one.tokens, other.tokens) * mostUneven(least) &&
  !encloses(one, other) &&
  !encloses(other, one);

const mostUneven = (least: number): number => least / (2 - least);

/** The sketches of functions that are 80% alike agree on 45% of their bins or more, all but one time in 400. */
const leastAgreement = (least: number): number => Math.max(least - 0.35, 0.1);

function agreement({ sketch: one }: SketchedFunction, { sketch: other }: SketchedFunction): number {
  let equal = 0;
  let filled = 0;
  for (let bin = 0; bin < BINS; bin++) {
    if (one[bin] === EMPTY && other[bin] === EMPTY) continue;
    filled++;
    if (one[bin] === other[bin]) equal++;
  }
  return filled === 0 ? 0 : equal / filled;
}
