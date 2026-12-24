import { SWEEPING, type Commit } from '../../analysis/git-history.js';
import { groupBy } from '../../domain/group-by.js';
import type { Finding } from './finding.js';

/** A file worth untangling before others: hard to follow, and changed often enough that this keeps costing time. */
export interface StartingPoint {
  file: string;
  /** Commits that changed it, of those looked at. */
  changes: number;
  /** Files that import it. */
  usedBy: number;
  /** Functions over the limits of complexity, the worst first. */
  complex: string[];
  /** How many files the circle has that it is in, or 0. */
  circle: number;
  /** Functions of it that are repeated elsewhere. */
  repeated: number;
}

/** The files with the most trouble for each change made to them, the worst first. */
export function startingPoints(
  findings: readonly Finding[],
  commits: readonly Commit[],
  importers: ReadonlyMap<string, number>,
): StartingPoint[] {
  const complexity = findings.filter(({ rule }) => rule === 'complexity');
  const changes = countOf(commits.flatMap(({ files }) => (files.length <= SWEEPING ? files : [])));
  const repeated = countOf(
    findings.flatMap(({ rule, sites }) => (rule === 'duplication' ? sites.map(({ file }) => file) : [])),
  );
  const circles = new Map(
    findings.flatMap(({ rule, files = [] }) =>
      rule === 'dependency-cycle' ? files.map((file) => [file, files.length] as const) : [],
    ),
  );
  return [...groupBy(complexity, ({ sites }) => sites[0]!.file)]
    .map(([file, own]) => {
      const trouble = own.reduce((sum, { score }) => sum + score, 0);
      const point: StartingPoint = {
        file,
        changes: changes.get(file) ?? 0,
        usedBy: importers.get(file) ?? 0,
        complex: own.map(({ sites }) => sites[0]!.name!),
        circle: circles.get(file) ?? 0,
        repeated: repeated.get(file) ?? 0,
      };
      // Without a history, only the trouble counts.
      return { point, weight: trouble * (1 + point.changes) };
    })
    .sort((left, right) => right.weight - left.weight || (left.point.file < right.point.file ? -1 : 1))
    .map(({ point }) => point);
}

function countOf(files: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) counts.set(file, (counts.get(file) ?? 0) + 1);
  return counts;
}
