import { batches } from '../storage/db.js';
import type { ScipDatabase } from '../storage/db.js';
import {
  importedFilePairs,
  importsFrom,
  importsInto,
  loadsFrom,
  loadsOf,
  type FileLoad,
} from '../storage/file-imports.js';
import { createPerDbValue } from '../storage/per-db-cache.js';

/**
 * `import`: the user names the file. `path`: it holds its path, as for a worker, and does not import it. `symbol-use`: it
 * only uses its symbols, which a third file passes on.
 */
export type FileDependencyRelation = 'import' | 'path' | 'symbol-use';
export type FileDependencyDirection = 'forward' | 'reverse';

/** Files directly related to the selected paths in one direction. */
export function fileDependencies(
  db: ScipDatabase,
  direction: FileDependencyDirection,
  selectedPaths: readonly string[],
): Map<string, FileDependencyRelation> {
  if (selectedPaths.length === 0) return new Map();
  const related = direction === 'forward' ? dependenciesOf(db, selectedPaths) : dependentsOf(db, selectedPaths);
  for (const path of related.keys()) if (selectedPaths.includes(path)) related.delete(path);
  return related;
}

function dependenciesOf(db: ScipDatabase, selected: readonly string[]): Map<string, FileDependencyRelation> {
  const related = new Map<string, FileDependencyRelation>();
  for (const { path, relation } of filesUsedBy(db, selected)) related.set(path, relation);
  for (const { target } of pathsAmong(loadsFrom(db, idsOf(db, selected)))) related.set(target, 'path');
  for (const { target } of importsFrom(db, selected)) if (target) related.set(target, 'import');
  return related;
}

function dependentsOf(db: ScipDatabase, selected: readonly string[]): Map<string, FileDependencyRelation> {
  const related = new Map<string, FileDependencyRelation>();
  for (const { path, relation } of filesUsing(db, selected)) related.set(path, relation);
  for (const { file } of pathsAmong(loadsOf(db, idsOf(db, selected)))) related.set(file, 'path');
  for (const { file } of importsInto(db, selected)) related.set(file, 'import');
  return related;
}

const pathsAmong = (loads: readonly FileLoad[]): FileLoad[] => loads.filter(({ byPath }) => byPath);

const idsOf = (db: ScipDatabase, files: readonly string[]): number[] =>
  db
    .all<{
      id: number;
    }>('SELECT id FROM documents WHERE relative_path IN (SELECT value FROM json_each(?))', JSON.stringify(files))
    .map(({ id }) => id);

const FILE_GRAPH = createPerDbValue<ReadonlyMap<string, ReadonlySet<string>>>();

/**
 * Which file depends on which. TypeScript and JavaScript files depend on what
 * they import. Files of other languages depend on the files whose symbols they
 * use, because their imports often name packages rather than files.
 */
export function fileGraph(db: ScipDatabase): ReadonlyMap<string, ReadonlySet<string>> {
  return FILE_GRAPH.get(db, () => {
    const graph = new Map<string, Set<string>>();
    const add = (from: string, to: string): void => {
      if (from === to) return;
      const targets = graph.get(from);
      if (targets) targets.add(to);
      else graph.set(from, new Set([to]));
    };
    for (const { from, to } of importedFilePairs(db)) add(from, to);
    for (const { from, to } of filePairsByUse(db)) add(from, to);
    return graph;
  });
}

/** The first chunk that defines the symbol. Merged declarations have several. */
const DEFINING_CHUNK = (symbol: string): string =>
  `(SELECT first.chunk_id FROM mentions first WHERE first.symbol_id = ${symbol} AND first.role = 1
     ORDER BY first.chunk_id LIMIT 1)`;

function filePairsByUse(db: ScipDatabase): Array<{ from: string; to: string }> {
  return db.all(
    `SELECT DISTINCT user_document.relative_path AS "from", owner.relative_path AS "to"
       FROM documents user_document
       CROSS JOIN chunks user_chunk ON user_chunk.document_id = user_document.id
       CROSS JOIN mentions usage ON usage.chunk_id = user_chunk.id
       CROSS JOIN chunks owner_chunk ON owner_chunk.id = ${DEFINING_CHUNK('usage.symbol_id')}
       CROSS JOIN documents owner ON owner.id = owner_chunk.document_id
      WHERE user_document.hash IS NULL AND usage.role != 1 AND owner.id != user_document.id`,
  );
}

interface RelatedFile {
  path: string;
  relation: FileDependencyRelation;
}

/** Imports are known for the languages the engine reads and for Python. In others, using a symbol is all that shows. */
const RELATION = `CASE WHEN user_document.hash IS NULL
    AND NOT EXISTS (SELECT 1 FROM imports WHERE document_id = user_document.id) THEN 'import' ELSE 'symbol-use' END`;

/** Files that define a symbol the selected files mention. */
function filesUsedBy(db: ScipDatabase, selected: readonly string[]): RelatedFile[] {
  return relatedInBatches(
    db,
    selected,
    (places) => `SELECT DISTINCT owner.relative_path AS path, ${RELATION} AS relation
       FROM documents user_document
       CROSS JOIN chunks user_chunk ON user_chunk.document_id = user_document.id
       CROSS JOIN mentions usage ON usage.chunk_id = user_chunk.id
       CROSS JOIN chunks owner_chunk ON owner_chunk.id = ${DEFINING_CHUNK('usage.symbol_id')}
       CROSS JOIN documents owner ON owner.id = owner_chunk.document_id
      WHERE user_document.relative_path IN (${places}) AND usage.role != 1 AND owner.id != user_document.id`,
  );
}

/** Files that mention a symbol the selected files define. */
function filesUsing(db: ScipDatabase, selected: readonly string[]): RelatedFile[] {
  return relatedInBatches(
    db,
    selected,
    (places) => `SELECT DISTINCT user_document.relative_path AS path, ${RELATION} AS relation
       FROM documents owner
       CROSS JOIN chunks owner_chunk ON owner_chunk.document_id = owner.id
       CROSS JOIN mentions definition ON definition.chunk_id = owner_chunk.id
       CROSS JOIN mentions usage ON usage.symbol_id = definition.symbol_id
       CROSS JOIN chunks user_chunk ON user_chunk.id = usage.chunk_id
       CROSS JOIN documents user_document ON user_document.id = user_chunk.document_id
      WHERE owner.relative_path IN (${places}) AND definition.role = 1
            AND definition.chunk_id = ${DEFINING_CHUNK('definition.symbol_id')}
            AND usage.role != 1 AND user_document.id != owner.id`,
  );
}

function relatedInBatches(
  db: ScipDatabase,
  paths: readonly string[],
  query: (places: string) => string,
): RelatedFile[] {
  const result: RelatedFile[] = [];
  for (const batch of batches(paths)) {
    result.push(...db.all<RelatedFile>(query(batch.map(() => '?').join(',')), ...batch));
  }
  return result;
}
