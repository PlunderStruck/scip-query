/** Which files load which others when the program runs, leaving out tests. */
import { sourceRole } from '../../analysis/source-roles.js';
import type { ScipDatabase } from '../../storage/db.js';
import { namedFilePairs, projectImports } from '../../storage/file-imports.js';

interface Load {
  from: string;
  /** Null for what is not a file of the project. */
  to: string | null;
  /** As written. Null when a string holds the path, as for a worker. */
  path: string | null;
  /** It happens at some time after its file has loaded, if at all. */
  isLate: boolean;
}

const LATE: ReadonlySet<string> = new Set(['dynamic-import', 'late-require']);

export function runTimeLoads(db: ScipDatabase): Load[] {
  const isTest = (file: string): boolean => sourceRole(file, db.config.architecture) !== null;
  return [
    ...projectImports(db)
      .filter(({ typesOnly, form }) => !typesOnly && form !== 'type-import')
      .map(({ file, target, specifier, form }) => ({
        from: file,
        to: target,
        path: specifier,
        isLate: LATE.has(form),
      })),
    ...namedFilePairs(db).map(({ from, to }) => ({ from, to, path: null, isLate: true })),
  ].filter(({ from, to }) => from !== to && !isTest(from));
}

/** Files that do something when they load, and whether all of that is making what they declare. */
export const filesThatRun = (db: ScipDatabase): { file: string; onlyMakes: boolean }[] =>
  db
    .all<{ file: string; acts: number }>(
      `SELECT d.relative_path AS file, max(r.symbol_id = d.symbol_id) AS acts
         FROM defn_enclosing_ranges r JOIN documents d ON d.id = r.document_id
        WHERE r.runs > 0 GROUP BY d.id`,
    )
    .map(({ file, acts }) => ({ file, onlyMakes: acts === 0 }));
