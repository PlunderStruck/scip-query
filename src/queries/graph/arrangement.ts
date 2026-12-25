/** Which code of files that import each other goes where, so that the files can be put in an order. */
import { componentNumbers } from '../../analysis/strongly-connected-components.js';
import { groupBy } from '../../domain/group-by.js';
import { closingEdges, leads } from './back-edges.js';
import type { CodeUnits, Detour, SourceUnit } from './code-units.js';
import { layersOf, type UnitLayer } from './file-layers.js';
import type { UnitEdge } from './joined-units.js';
import { orderFiles, STAYS, type CodeUnit } from './file-order.js';

/** Code of so many files and lines that needs itself in a loop may share one file. */
const FEW_FILES = 4;
const FEW_LINES = 600;
/** What it takes to move something apart from its lines: an export and the imports. */
const EACH = 3;
/** The same for a member of a class, whose users have to name it differently or the class has to pass it on. */
const EACH_MEMBER = 10;
/** Giving up a use within a file helps as well, but is harder to see through. */
const WITHIN_FILE = 4;

/** Everything about a circle by the numbers of its files and units. */
export interface Arranged {
  /** Uses to give up. */
  given: UnitEdge[];
  layers: UnitLayer[];
  detours: Detour[];
  /** Of a class that moves, the static members that do not go along. */
  membersLeft(unit: number): number[];
}

export function arrange(code: CodeUnits, files: readonly string[]): Arranged {
  const { groups, given } = withoutLoops(code);
  const layers = new Arrangement(code, groups, given).layers();
  const homes = new Homes(code, files.length, layers, given);
  homes.takeMembersAlong();
  return {
    given,
    ...homes.withImports(files),
    membersLeft: (unit) => homes.membersElsewhere(unit),
  };
}

/** Where each unit ends up: the number of its file, or of the new one that a layer stands for. */
class Homes {
  readonly #home: number[];
  readonly #users: number[][];
  readonly #isGiven: (source: number, target: number) => boolean;

  constructor(
    private readonly code: CodeUnits,
    private readonly files: number,
    private readonly layers: readonly UnitLayer[],
    given: readonly UnitEdge[],
  ) {
    this.#isGiven = edgeSet(given);
    this.#home = code.units.map(({ file }) => file);
    this.#users = code.units.map(() => []);
    code.needs.forEach((own, unit) => {
      for (const need of own.keys()) this.#users[need]!.push(unit);
    });
    layers.forEach(({ file, takes }, at) => {
      for (const unit of takes) this.#home[unit] = file ?? files + at;
    });
  }

  /** Static members go with a class that moves, unless its new place needs something that needs them. */
  takeMembersAlong(): void {
    for (const unit of this.layers.flatMap(({ takes }) => takes)) {
      const home = this.#home[unit]!;
      const { file } = this.code.units[unit]!;
      let along = this.#membersOf(unit).filter((member) => this.#home[member] === file);
      for (const member of along) this.#home[member] = home;
      while (along.length > 0) {
        const targets = this.#targets();
        const isInTheWay = (user: number): boolean =>
          this.#home[user] !== home && leads(targets, home, this.#home[user]!);
        const left = along.filter((member) => this.#users[member]!.some(isInTheWay));
        if (left.length === 0) break;
        for (const member of left) this.#home[member] = file;
        along = along.filter((member) => !left.includes(member));
      }
    }
  }

  #membersOf = (unit: number): number[] =>
    this.code.units.flatMap(({ within }, member) => (within === unit ? [member] : []));

  membersElsewhere(unit: number): number[] {
    return this.#membersOf(unit).filter((member) => this.#home[member] !== this.#home[unit]);
  }

  /** For each home the others that its code needs. */
  #targets(): number[][] {
    const targets = Array.from({ length: this.files + this.layers.length }, () => new Set<number>());
    this.code.needs.forEach((own, unit) => {
      for (const need of own.keys()) if (!this.#isGiven(unit, need)) targets[this.#home[unit]!]!.add(this.#home[need]!);
    });
    return targets.map((own) => [...own]);
  }

  /** Imports that would close a circle again once everything else is done, and the layers in an order that suits the others. */
  withImports(files: readonly string[]): Pick<Arranged, 'detours' | 'layers'> {
    const targets = this.#targets();
    const numbers = new Map(files.map((file, number) => [file, number]));
    const detours = this.code.detours.filter(({ from, through }) => {
      const [source, target] = [numbers.get(from)!, numbers.get(through)!];
      if (leads(targets, target, source)) return true;
      targets[source]!.push(target);
      return false;
    });
    const homes = this.layers.map(({ file }, at) => file ?? files.length + at);
    const places = new Map(targetsFirst(targets, homes).map((home, place) => [home, place]));
    const layers = homes
      .map((home, at) => ({ place: places.get(home)!, layer: this.layers[at]! }))
      .sort((left, right) => left.place - right.place)
      .map(({ layer }) => layer);
    return { detours, layers };
  }
}

/** Some nodes and all that they lead to, each after what it leads to, and otherwise as they were. */
function targetsFirst(targets: readonly (readonly number[])[], nodes: readonly number[]): number[] {
  const order: number[] = [];
  const entered = new Set<number>();
  const entering = (all: readonly number[]) => all.map((node) => ({ node, isLeft: false })).reverse();
  const open = entering(nodes);
  for (let next = open.pop(); next; next = open.pop()) {
    const { node, isLeft } = next;
    if (isLeft) order.push(node);
    if (isLeft || entered.has(node)) continue;
    entered.add(node);
    open.push({ node, isLeft: true }, ...entering(targets[node]!));
  }
  return order;
}

function edgeSet(edges: readonly UnitEdge[]): (source: number, target: number) => boolean {
  const all = new Set(edges.map(({ source, target }) => `${source} ${target}`));
  return (source, target) => all.has(`${source} ${target}`);
}

const edgesOf = ({ needs }: CodeUnits): UnitEdge[] =>
  needs.flatMap((own, source) => [...own.keys()].map((target) => ({ source, target })));

/** Units that have to share a file, as each needs the others, and the uses to give up so that there are no more. */
function withoutLoops(code: CodeUnits): { groups: number[][]; given: UnitEdge[] } {
  const { units } = code;
  const edges = edgesOf(code);
  const fileOf = (unit: number): number => units[unit]!.file;
  const loops = groupsOf(units.length, edges).filter((loop) => new Set(loop.map(fileOf)).size > 1);
  const given = loops.filter((loop) => !fitsOneFile(loop, units)).flatMap((loop) => usesToGiveUp(loop, edges, fileOf));
  const isGiven = new Set(given);
  return {
    groups: groupsOf(
      units.length,
      edges.filter((edge) => !isGiven.has(edge)),
    ),
    given,
  };
}

function groupsOf(units: number, edges: readonly UnitEdge[]): number[][] {
  const numbers = componentNumbers(units, edges);
  return [...groupBy(numbers.keys(), (unit) => numbers[unit]!).values()];
}

function fitsOneFile(loop: readonly number[], units: readonly SourceUnit[]): boolean {
  const files = groupBy(loop, (unit) => units[unit]!.file);
  const fixed = new Set(loop.filter((unit) => units[unit]!.stays).map((unit) => units[unit]!.file));
  const sizes = [...files.values()].map((own) => own.reduce((sum, unit) => sum + linesOf(units[unit]!), 0));
  const moved = sizes.reduce((sum, size) => sum + size, 0) - Math.max(...sizes);
  return fixed.size < 2 && files.size <= FEW_FILES && moved <= FEW_LINES;
}

const linesOf = ({ parts }: SourceUnit): number =>
  parts.reduce((sum, { startLine, endLine }) => sum + endLine - startLine + 1, 0);

/** Uses without which the units of a loop no longer need themselves across files. */
function usesToGiveUp(
  loop: readonly number[],
  edges: readonly UnitEdge[],
  fileOf: (unit: number) => number,
): UnitEdge[] {
  const isInside = new Set(loop);
  const inside = edges.filter(({ source, target }) => isInside.has(source) && isInside.has(target));
  const within = inside.filter(({ source, target }) => fileOf(source) === fileOf(target));
  // Code of one file may need itself. It counts as one.
  const together = groupsOf(Math.max(...loop) + 1, within);
  const numbers = new Map(together.flatMap((group, number) => group.map((unit) => [unit, number] as const)));
  const between = inside.flatMap((edge) => {
    const [source, target] = [numbers.get(edge.source)!, numbers.get(edge.target)!];
    const weight = fileOf(edge.source) === fileOf(edge.target) ? WITHIN_FILE : 1;
    return source === target ? [] : [{ source, target, weight, edge }];
  });
  return closingEdges(together.length, between).map(({ edge }) => edge);
}

/** The units of a circle once none needs itself any more across files. */
class Arrangement {
  /** For each group the unit it is seen as, in the file with most of it. */
  readonly #units: CodeUnit[];
  readonly #needs: number[][];

  constructor(
    private readonly code: CodeUnits,
    private readonly groups: readonly (readonly number[])[],
    given: readonly UnitEdge[],
  ) {
    const groupOf = new Map(groups.flatMap((group, number) => group.map((unit) => [unit, number] as const)));
    const isGiven = edgeSet(given);
    this.#units = groups.map((group) => this.#asOne(group));
    this.#needs = groups.map((group, number) => {
      const needs = group.flatMap((unit) =>
        [...code.needs[unit]!.keys()].filter((need) => !isGiven(unit, need)).map((need) => groupOf.get(need)!),
      );
      return [...new Set(needs)].filter((need) => need !== number);
    });
  }

  #asOne(group: readonly number[]): CodeUnit {
    const weights = [...groupBy(group, (unit) => this.code.units[unit]!.file)].map(([file, own]) => ({
      file,
      weight: own.reduce((sum, unit) => sum + this.#weight(unit), 0),
    }));
    return weights.reduce((best, one) => (one.weight > best.weight ? one : best));
  }

  #weight(unit: number): number {
    const own = this.code.units[unit]!;
    return own.stays ? STAYS : linesOf(own) + (own.within === null ? EACH : EACH_MEMBER);
  }

  /** The files that code moves between, circle by circle, those first that others need. */
  layers(): UnitLayer[] {
    const files = Math.max(...this.#units.map(({ file }) => file)) + 1;
    const between = this.#needs.flatMap((needs, unit) =>
      needs.map((need) => ({ source: this.#units[unit]!.file, target: this.#units[need]!.file })),
    );
    const numbers = componentNumbers(files, between);
    const circles = groupBy(this.#units.keys(), (unit) => numbers[this.#units[unit]!.file]!);
    return [...circles]
      .sort(([left], [right]) => left - right)
      .flatMap(([, units]) => this.#layersOf(units))
      .map(({ file, takes }) => ({ file, takes: takes.flatMap((group) => this.#moving(this.groups[group]!, file)) }));
  }

  /** Of a group that moves to a file, or is put together there, what is not there yet. */
  #moving = (group: readonly number[], file: number | null): number[] =>
    group.filter((unit) => this.code.units[unit]!.file !== file);

  #layersOf(units: readonly number[]): UnitLayer[] {
    const files = [...new Set(units.map((unit) => this.#units[unit]!.file))];
    const isScattered = (unit: number): boolean => this.#moving(this.groups[unit]!, this.#units[unit]!.file).length > 0;
    if (files.length === 1) {
      const takes = units.filter(isScattered);
      return takes.length > 0 ? [{ file: files[0]!, takes }] : [];
    }
    const own = units.map((unit) => ({ ...this.#units[unit]!, file: files.indexOf(this.#units[unit]!.file) }));
    const number = new Map(units.map((unit, at) => [unit, at]));
    const needs = units.map((unit) => this.#needs[unit]!.flatMap((need) => number.get(need) ?? []));
    const order = orderFiles(files.length, own, needs);
    const stayed = new Set(order.moved);
    return layersOf(order, own, needs).map(({ file, takes }) => ({
      file: file === null ? null : files[file]!,
      takes: [
        ...takes,
        ...own.flatMap((unit, at) => (unit.file === file && !stayed.has(at) && isScattered(units[at]!) ? [at] : [])),
      ].map((at) => units[at]!),
    }));
  }
}
