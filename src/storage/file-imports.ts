import { batches, type ScipDatabase } from './db.js';

/**
 * `reexport-all`: `export * from` or `module.exports = require()`, with or without a name for the whole.
 * `late-require`: a `require` in a function, which does nothing while the file loads.
 */
type ImportForm =
  | 'import'
  | 'reexport'
  | 'reexport-all'
  | 'require'
  | 'late-require'
  | 'dynamic-import'
  | 'type-import';

/** `asset`: a file that holds no code, such as a stylesheet. `nowhere`: a relative or aliased path that matches no file. */
type ImportDestination = 'file' | 'package' | 'asset' | 'nowhere';

/** One place where a TypeScript or JavaScript file names another module. */
export interface FileImport {
  file: string;
  /** Zero-based. */
  line: number;
  form: ImportForm;
  /** Erased when compiled. */
  typesOnly: boolean;
  destination: ImportDestination;
  /** The indexed file it leads to, for `destination: 'file'`. */
  target: string | null;
  specifier: string;
}

/** `imports.form` of a string that holds the path of a file, or of a path that is put together. It imports nothing. */
const PATH_STRING = 5;
/** `imports.leads` of `require(file)` in a file that does not tell what `file` is. */
const UNKNOWN_PATH = 5;
/** Position is `imports.form`. */
const FORMS: readonly (ImportForm | undefined)[] = [
  'import',
  'reexport',
  'require',
  'dynamic-import',
  'type-import',
  undefined,
  'reexport-all',
  'late-require',
];
const DESTINATIONS: readonly ImportDestination[] = ['file', 'package', 'asset', 'nowhere'];

/** Imports the given files write. */
export function importsFrom(db: ScipDatabase, files: readonly string[]): FileImport[] {
  return [...batches(files)].flatMap((batch) =>
    readImports(db, `d.relative_path IN (${batch.map(() => '?').join(',')})`, batch),
  );
}

/** Imports that lead to the given files. */
export function importsInto(db: ScipDatabase, files: readonly string[]): FileImport[] {
  return [...batches(files)].flatMap((batch) =>
    readImports(
      db,
      `i.target_id IN (SELECT symbol_id FROM documents WHERE relative_path IN (${batch.map(() => '?').join(',')}))`,
      batch,
    ),
  );
}

/** Every import in the project. */
export function projectImports(db: ScipDatabase): FileImport[] {
  const documents = db.all<{ id: number; path: string; symbol: number | null }>(
    `SELECT id, relative_path AS path, symbol_id AS symbol FROM documents d WHERE 1`,
  );
  const files = new Map(documents.map(({ id, path }) => [id, path]));
  const modules = new Map(documents.map(({ symbol, path }) => [symbol, path]));
  // Joining the names in SQL would copy each path once per import.
  const rows = db.all<Omit<ImportRow, 'file' | 'target'> & { document: number; target: number | null }>(
    `SELECT document_id AS document, line, form, types_only AS typesOnly, leads, target_id AS target, specifier
       FROM imports WHERE form != ${PATH_STRING} ORDER BY id`,
  );
  return rows.flatMap(({ document, target, ...row }) => {
    const file = files.get(document);
    return file === undefined
      ? []
      : [importOf({ ...row, file, target: target === null ? null : (modules.get(target) ?? null) })];
  });
}

/** Every distinct pair of files where the first imports the second. */
export function importedFilePairs(db: ScipDatabase): Array<{ from: string; to: string }> {
  return db.all(
    `SELECT DISTINCT d.relative_path AS "from", t.relative_path AS "to"
       FROM imports i
       JOIN documents d ON d.id = i.document_id
       JOIN documents t ON t.symbol_id = i.target_id
      WHERE t.id != d.id AND i.form != ${PATH_STRING}`,
  );
}

/** Every distinct pair of files where a string in the first holds the path of the second, as in `new Worker('./pool.js')`. */
export function namedFilePairs(db: ScipDatabase): Array<{ from: string; to: string }> {
  return db.all(
    `SELECT DISTINCT d.relative_path AS "from", t.relative_path AS "to"
       FROM imports i
       JOIN documents d ON d.id = i.document_id
       JOIN documents t ON t.symbol_id = i.target_id
      WHERE i.form = ${PATH_STRING}`,
  );
}

/** Where a file loads another by a path that only running it tells. Zero-based. */
export function unknownLoads(db: ScipDatabase): Array<{ file: string; line: number }> {
  return db.all(
    `SELECT DISTINCT d.relative_path AS file, i.line FROM imports i JOIN documents d ON d.id = i.document_id
      WHERE i.leads = ${UNKNOWN_PATH} ORDER BY d.relative_path, i.line`,
  );
}

interface ImportRow {
  file: string;
  line: number;
  form: number;
  typesOnly: number;
  leads: number;
  target: string | null;
  specifier: string;
}

function readImports(db: ScipDatabase, where: string, parameters: readonly string[]): FileImport[] {
  return db
    .all<ImportRow>(
      `SELECT d.relative_path AS file, i.line, i.form, i.types_only AS typesOnly, i.leads,
              t.relative_path AS target, i.specifier
         FROM imports i
         JOIN documents d ON d.id = i.document_id
         LEFT JOIN documents t ON t.symbol_id = i.target_id
        WHERE ${where} AND i.form != ${PATH_STRING}
        ORDER BY i.id`,
      ...parameters,
    )
    .map(importOf);
}

export const importOf = ({ file, line, form, typesOnly, leads, target, specifier }: ImportRow): FileImport => ({
  file,
  line,
  form: FORMS[form]!,
  typesOnly: typesOnly === 1,
  destination: DESTINATIONS[leads]!,
  target,
  specifier,
});
