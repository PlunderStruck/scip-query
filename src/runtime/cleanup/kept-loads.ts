/** What has to go on loading although nothing needs its names any more, because loading it does something. */
import { groupBy } from '../../domain/group-by.js';
import { reach } from '../../domain/reach.js';
import { filesThatRun, runTimeLoads } from '../../queries/cleanup/run-time-loads.js';
import type { ScipDatabase } from '../../storage/db.js';
import { loadedPaths, pathsLoadedBare } from './module-loads.js';

/** New text by file, or null for a file to delete. */
export type FileEdits = Map<string, string | null>;

interface Load {
  from: string;
  /** A file, or a package by its name. */
  to: string;
  path: string;
  isLost: boolean;
}

/**
 * Module paths, by the file that has to keep loading them. Taking the last name out of an import takes the import
 * too. That is as it should be, unless loading what it led to does something, and a program does not load that any
 * other way. Where that is only making what it declares, one program that still loads it is enough. `unused` are the
 * files that go as a whole.
 */
export function loadsToKeep(
  db: ScipDatabase,
  edits: FileEdits,
  unused: ReadonlySet<string>,
  read: (file: string) => string,
): Map<string, Set<string>> {
  const lost = [...edits].flatMap(([file, text]) => lostPaths(file, read(file), text));
  if (lost.length === 0) return new Map();

  const lostHere = new Set(lost.map(({ file, path }) => `${file} ${path}`));
  const bare = new Set(lost.flatMap(({ path, isBare }) => (isBare ? [path] : [])));
  const loads = runTimeLoads(db).flatMap(({ from, to, path, isLate }) => {
    const target = to ?? (path !== null && bare.has(path) ? path : null);
    const isLost = lostHere.has(`${from} ${path}`);
    return target === null ? [] : [{ from, to: target, path: path ?? '', isLost, isLate: isLate && !isLost }];
  });
  const stays = (one: string): boolean => edits.get(one) !== null;
  const graph = new LoadGraph(loads, stays);
  // A file that goes because nothing is left in it stays when it was there to be run.
  const isProgram = (file: string): boolean => !unused.has(file);
  const loaded = graph.loadedBy(graph.starts.filter(isProgram));
  const acting = new Set([
    ...bare,
    ...filesThatRun(db).flatMap(({ file, onlyMakes }) =>
      stays(file) && !(onlyMakes && loaded.has(file)) ? [file] : [],
    ),
  ]);
  const inDanger = [...graph.losing].filter((file) => graph.missing(file, acting).length > 0);
  const kept = new Map<string, Set<string>>();
  for (const { from, path } of graph
    .startsOf(inDanger)
    .filter(isProgram)
    .flatMap((file) => graph.keep(file, acting)))
    kept.set(from, (kept.get(from) ?? new Set()).add(path));
  return kept;
}

class LoadGraph {
  /** Files that load less than before by themselves. */
  readonly losing: ReadonlySet<string>;
  /** What loads with each file, before and after. */
  readonly #before: Map<string, string[]>;
  readonly #after: Map<string, string[]>;
  readonly #into: ReadonlyMap<string, readonly Load[]>;
  /** Files that no other loads. */
  readonly starts: readonly string[];

  constructor(loads: ReadonlyArray<Load & { isLate: boolean }>, stays: (file: string) => boolean) {
    const atOnce = loads.filter(({ isLate }) => !isLate);
    this.losing = new Set(atOnce.flatMap(({ from, isLost }) => (isLost ? [from] : [])));
    this.#into = groupBy(atOnce, ({ to }) => to);
    this.#before = leadsTo(atOnce);
    this.#after = leadsTo(loads.filter(({ from, isLost }) => !isLost && stays(from)));
    this.starts = [...this.#before.keys()].filter((file) => !this.#into.has(file));
  }

  /** What still loads with some files. */
  loadedBy = (files: readonly string[]): Set<string> => reach(this.#after, files);

  /** Those of some files that load with one before and not after. */
  missing(start: string, files: ReadonlySet<string>): string[] {
    const after = this.loadedBy([start]);
    return [...reach(this.#before, [start])].filter((file) => files.has(file) && !after.has(file));
  }

  /** Those that lead to some of these files, and what only a circle leads to. */
  startsOf(files: readonly string[]): string[] {
    const above = new Map([...this.#into].map(([to, loads]) => [to, loads.map(({ from }) => from)]));
    const starts = [...reach(above, files)].filter((one) => !this.#into.has(one));
    const started = reach(this.#before, starts);
    return [...starts, ...files.filter((file) => !started.has(file))];
  }

  /** Has a program load these files again, and says which loads that takes. */
  keep(start: string, files: ReadonlySet<string>): Load[] {
    const kept: Load[] = [];
    for (const file of this.missing(start, files)) {
      const after = this.loadedBy([start]);
      for (const load of after.has(file) ? [] : this.#wayTo(file, after)) {
        kept.push(load);
        this.#after.set(load.from, [...(this.#after.get(load.from) ?? []), load.to]);
      }
    }
    return kept;
  }

  /** The loads on a shortest way to a file from one of some others. */
  #wayTo(file: string, from: ReadonlySet<string>): Load[] {
    /** The first load of the way that goes on from each file. */
    const next = new Map<string, Load | null>([[file, null]]);
    for (const at of next.keys())
      for (const load of this.#into.get(at) ?? []) {
        if (next.has(load.from)) continue;
        next.set(load.from, load);
        if (!from.has(load.from)) continue;
        const way: Load[] = [];
        for (let step = next.get(load.from); step; step = next.get(step.to)) way.push(step);
        return way;
      }
    return [];
  }
}

const leadsTo = (loads: ReadonlyArray<{ from: string; to: string }>): Map<string, string[]> =>
  new Map([...groupBy(loads, ({ from }) => from)].map(([from, all]) => [from, all.map(({ to }) => to)]));

const CODE = /\.[cm]?[jt]sx?$/;

/** What a file loaded before its edit and does not any more. */
function lostPaths(
  file: string,
  before: string,
  after: string | null,
): { file: string; path: string; isBare: boolean }[] {
  if (!CODE.test(file)) return [];
  const left = after === null ? new Set() : loadedPaths(file, after);
  const bare = new Set(pathsLoadedBare(file, before));
  return [...loadedPaths(file, before)].flatMap((path) =>
    left.has(path) ? [] : [{ file, path, isBare: bare.has(path) && !path.startsWith('.') }],
  );
}
