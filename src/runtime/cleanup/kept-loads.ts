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
 * too. That is as it should be, unless no other code loads what it led to and loading that does something.
 * `unused` are the files that go as a whole.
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
  const atOnce = loads.filter(({ isLate }) => !isLate);
  const inDanger = reach(
    leadsTo(atOnce),
    atOnce.flatMap(({ to, isLost }) => (isLost ? [to] : [])),
  );
  const stays = (one: string): boolean => edits.get(one) !== null;
  const acting = [...filesThatRun(db), ...bare].filter((one) => inDanger.has(one) && stays(one));
  if (acting.length === 0) return new Map();

  const staying = loads.filter(({ from, isLost }) => !isLost && stays(from));
  const loaded = reach(
    leadsTo(staying),
    staying.flatMap(({ from, to }) => (!inDanger.has(from) && inDanger.has(to) ? [to] : [])),
  );
  // A file that goes because nothing is left in it stays when it was there to be run.
  const isSafe = (file: string): boolean =>
    loaded.has(file) || (!inDanger.has(file) && (stays(file) || !unused.has(file)));
  const missing = acting.filter((one) => !loaded.has(one));
  const kept = new Map<string, Set<string>>();
  for (const { from, path } of missing.flatMap((one) => wayTo(one, atOnce, isSafe)))
    kept.set(from, (kept.get(from) ?? new Set()).add(path));
  return kept;
}

const leadsTo = (loads: ReadonlyArray<{ from: string; to: string }>): Map<string, string[]> =>
  new Map([...groupBy(loads, ({ from }) => from)].map(([from, all]) => [from, all.map(({ to }) => to)]));

/** The loads on a shortest way to a file from one that is sure to load. */
function wayTo(file: string, loads: readonly Load[], isSafe: (file: string) => boolean): Load[] {
  const byTarget = groupBy(loads, ({ to }) => to);
  /** The first load of the way that goes on from each file. */
  const next = new Map<string, Load | null>([[file, null]]);
  for (const at of next.keys())
    for (const load of byTarget.get(at) ?? []) {
      if (next.has(load.from)) continue;
      next.set(load.from, load);
      if (!isSafe(load.from)) continue;
      const way: Load[] = [];
      for (let step = next.get(load.from); step; step = next.get(step.to)) way.push(step);
      return way;
    }
  return [];
}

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
