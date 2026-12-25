/** Where the code that has to leave its file goes, once files have an order. */
import { groupBy } from '../../domain/group-by.js';
import { componentNumbers } from '../../analysis/strongly-connected-components.js';
import { needsFirst, type CodeUnit, type FileOrder } from './file-order.js';

export interface UnitLayer {
  /** Null for a new file. */
  file: number | null;
  /** Units that move there. */
  takes: number[];
}

/** Up to this weight, code goes to a file that has to do with it rather than to one of its own. */
const LITTLE = 60;

type Needs = readonly (readonly number[])[];

/** A new file, at a place between two files of the order. */
interface Piece {
  units: number[];
  /** The number of files below it, or the place of the file it became a part of. */
  place: number;
  joined: boolean;
}

/** The files with all that moves there, first those that need no other. Each needs only those before it. */
export function layersOf({ files, moved }: FileOrder, units: readonly CodeUnit[], needs: Needs): UnitLayer[] {
  const level = new Map(files.map((file, at) => [file, at]));
  const isMoved = new Set(moved);
  const levels = units.map(({ file }, unit) => (isMoved.has(unit) ? null : level.get(file)!));
  const pieces = piecesOf(placesBetween(levels, needs), units, needs);
  joinFiles(pieces, levels, units, needs);
  const layers = files.map((file, at) => ({
    at,
    layer: { file, takes: pieces.filter(({ joined, place }) => joined && place === at).flatMap((one) => one.units) },
  }));
  const own = pieces
    .filter(({ joined }) => !joined)
    .map(({ place, units: takes }) => ({ at: place, layer: { file: null, takes } }));
  return [...layers, ...own].sort((left, right) => left.at - right.at).map(({ layer }) => layer);
}

/**
 * For each unit that moves a place between files, above all it needs and below all that need it, and few places in all.
 * `levels` has the places of the files that the other units stay in.
 */
function placesBetween(levels: readonly (number | null)[], needs: Needs): Map<number, number> {
  const order = needsFirst(needs);
  const above = new Array<number>(needs.length).fill(-1);
  const below = new Array<number>(needs.length).fill(Infinity);
  for (const unit of order)
    for (const need of needs[unit]!) above[unit] = Math.max(above[unit]!, levels[need] ?? above[need]!);
  for (const unit of order.toReversed())
    for (const need of needs[unit]!) below[need] = Math.min(below[need]!, levels[unit] ?? below[unit]!);
  const places = new Map<number, number>();
  let place = -Infinity;
  // Each place is as high as the unit allows that has to be lowest.
  for (const unit of order.filter((one) => levels[one] === null).sort((left, right) => below[left]! - below[right]!)) {
    if (place <= above[unit]!) place = Math.min(below[unit]!, levels.length) - HALF;
    places.set(unit, place);
  }
  return places;
}

/** Places between files are not whole numbers. */
const HALF = 0.5;

/** What comes from one file to one place stays together, and so do pieces that need each other. */
function piecesOf(places: ReadonlyMap<number, number>, units: readonly CodeUnit[], needs: Needs): Piece[] {
  const parts = [...groupBy(places.keys(), (unit) => `${places.get(unit)} ${units[unit]!.file}`).values()];
  const partOf = new Map(parts.flatMap((part, at) => part.map((unit) => [unit, at] as const)));
  const edges = parts.flatMap((part, source) =>
    part
      .flatMap((unit) => needs[unit]!.flatMap((need) => partOf.get(need) ?? []))
      .map((target) => ({ source, target })),
  );
  // They are numbered so that each comes after what it needs.
  const numbers = componentNumbers(parts.length, edges);
  const pieces = [...groupBy(parts.keys(), (part) => numbers[part]!)].sort(([left], [right]) => left - right);
  return pieces.map(([, own], at) => {
    const all = own.flatMap((part) => parts[part]!);
    return { units: all, place: places.get(all[0]!)! + at / (pieces.length * 4), joined: false };
  });
}

/** Puts little pieces into the file that has most to do with them. */
function joinFiles(
  pieces: readonly Piece[],
  levels: readonly (number | null)[],
  units: readonly CodeUnit[],
  needs: Needs,
): void {
  const place = [...levels];
  for (const piece of pieces) for (const unit of piece.units) place[unit] = piece.place;
  for (const piece of pieces) {
    if (piece.units.reduce((sum, unit) => sum + units[unit]!.weight, 0) > LITTLE) continue;
    const isOwn = new Set(piece.units);
    const needed = piece.units.flatMap((unit) => needs[unit]!).filter((need) => !isOwn.has(need));
    const users = needs.flatMap((all, unit) => (!isOwn.has(unit) && all.some((need) => isOwn.has(need)) ? [unit] : []));
    const [least, most] = [
      Math.max(-1, ...needed.map((need) => place[need]!)),
      Math.min(Infinity, ...users.map((user) => place[user]!)),
    ];
    const near = groupBy(
      [...needed, ...users].filter((unit) => levels[unit] !== null),
      (unit) => levels[unit]!,
    );
    const fitting = [...near].filter(([level]) => level >= least && level <= most);
    if (fitting.length === 0) continue;
    const [level] = fitting.reduce((best, one) => (one[1].length > best[1].length ? one : best));
    piece.place = level;
    piece.joined = true;
    for (const unit of piece.units) place[unit] = level;
  }
}
