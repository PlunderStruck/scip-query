import type { ScipDatabase } from '../../storage/db.js';
import {
  fileDependencies,
  type FileDependencyDirection,
  type FileDependencyRelation,
} from '../../symbols/graph/file-dep-graph.js';
import { resolveFile } from '../internal/file-resolution.js';

export interface DepResult {
  relativePath: string;
  /** `symbol-use` files are never named in an import; their symbols arrive through a re-export or an inferred type. */
  relation: FileDependencyRelation;
}

/** What internal files does this file depend on? (forward dependencies) */
export function deps(db: ScipDatabase, filePattern: string): DepResult[] {
  return relatedFiles(db, 'forward', filePattern);
}

/** What files depend on this file/module? (reverse dependencies) */
export function rdeps(db: ScipDatabase, filePattern: string): DepResult[] {
  return relatedFiles(db, 'reverse', filePattern);
}

function relatedFiles(db: ScipDatabase, direction: FileDependencyDirection, filePattern: string): DepResult[] {
  return [...fileDependencies(db, direction, [resolveFile(db, filePattern)])]
    .map(([relativePath, relation]) => ({ relativePath, relation }))
    .sort(
      (left, right) => left.relation.localeCompare(right.relation) || (left.relativePath < right.relativePath ? -1 : 1),
    );
}
