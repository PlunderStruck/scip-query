import { openPackages } from '../../analysis/package-files.js';
import type { DeadOptions } from '../../domain/types.js';
import type { ScipDatabase } from '../../storage/db.js';
import { pathScope } from '../../storage/scip-documents.js';
import { unusedByReference } from './unused-by-reference.js';
import { unusedCode, type UnusedDeclaration, type UnusedFile, type UnusedReport } from './unused.js';

/** Code nothing in use needs, largest first. Rust, Python and others only appear under `declarations`. */
export function dead(db: ScipDatabase, { scope, minLoc = 1 }: DeadOptions = {}): UnusedReport {
  const inScope = pathScope(db, scope);
  const wanted = <T extends UnusedFile | UnusedDeclaration>(found: readonly T[]): T[] =>
    found
      .filter(({ file, loc }) => loc >= minLoc && inScope(file))
      .sort((left, right) => right.loc - left.loc || (left.file < right.file ? -1 : 1));
  const { files, declarations, testOnlyFiles, testOnlyDeclarations, needlessExports } = unusedCode(db);
  const found = {
    files: wanted(files),
    declarations: wanted([...declarations, ...unusedByReference(db)]),
    testOnlyFiles: wanted(testOnlyFiles),
    testOnlyDeclarations: wanted(testOnlyDeclarations),
    needlessExports: wanted(needlessExports),
  };
  const places = Object.values(found).flatMap((rows) => rows.map(({ file }) => file));
  return { ...found, openPackages: openPackages(db, places) };
}
