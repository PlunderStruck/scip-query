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
  /** Where that file could be, for `destination: 'nowhere'`. */
  missing?: readonly string[];
}

/**
 * `imports.form` of a string that holds the path of a file, or of a path that is put together. It imports nothing. The
 * second is for what runs that file, as `new Worker('./pool.js')` does, and the third for what gets all that it holds,
 * as `import()` does with a path that is put together.
 */
const [NAMES_PATH, RUNS_PATH, GIVES_PATH] = [5, 10, 11];
/** The same for a folder or a pattern of paths, which a function gets that may look into it, or that is only written down. */
const [HANDS_FOLDER, NAMES_FOLDER] = [12, 13];
/** All of them in SQL. */
export const BY_PATH = `(${NAMES_PATH}, ${RUNS_PATH}, ${GIVES_PATH}, ${HANDS_FOLDER}, ${NAMES_FOLDER})`;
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
  // These two name nothing of the file.
  'import',
  'require',
];
/** `imports.form` of what has a file run: `import()`, a string with its path, a late `require`, and imports that name nothing. */
const LOADING = '3, 5, 7, 8, 9, 10, 11';
/** `imports.form` of `import()`, and of `export * from`. */
const [IMPORT_CALL, REEXPORT_ALL] = [3, 6];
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
    `SELECT document_id AS document, line, form, types_only AS typesOnly, leads, target_id AS target, specifier, probed
       FROM imports WHERE form NOT IN ${BY_PATH} ORDER BY id`,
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
      WHERE t.id != d.id AND i.form NOT IN ${BY_PATH}`,
  );
}

/** Every distinct pair of files where a string in the first holds the path of the second, as in `new Worker('./pool.js')`. */
export function namedFilePairs(db: ScipDatabase): Array<{ from: string; to: string }> {
  return db.all(
    `SELECT DISTINCT d.relative_path AS "from", t.relative_path AS "to"
       FROM imports i
       JOIN documents d ON d.id = i.document_id
       JOIN documents t ON t.symbol_id = i.target_id
      WHERE i.form IN ${BY_PATH}`,
  );
}

/** A place that names a folder or a pattern of paths. */
export interface NamedFolder {
  file: string;
  /** Zero-based. */
  line: number;
  /** `./src/jobs` from the root of the project, `src/jobs` or `*\/jobs` when nobody knows where it starts, or `./src/*.job.ts`. */
  path: string;
  /** Some function gets it that may look into the folder. */
  isHanded: boolean;
}

/** Every folder and every pattern of paths that code says. */
export const namedFolders = (db: ScipDatabase): NamedFolder[] =>
  db
    .all<{ file: string; line: number; path: string; form: number }>(
      `SELECT d.relative_path AS file, i.line, i.specifier AS path, i.form
         FROM imports i JOIN documents d ON d.id = i.document_id WHERE i.form IN (${HANDS_FOLDER}, ${NAMES_FOLDER})`,
    )
    .map(({ form, ...one }) => ({ ...one, isHanded: form === HANDS_FOLDER }));

/** Where a file loads another by a path that only running it tells. Zero-based. */
export function unknownLoads(db: ScipDatabase): Array<{ file: string; line: number }> {
  return db.all(
    `SELECT DISTINCT d.relative_path AS file, i.line FROM imports i JOIN documents d ON d.id = i.document_id
      WHERE i.leads = ${UNKNOWN_PATH} ORDER BY d.relative_path, i.line`,
  );
}

/** A place that has a file run without naming what it wants of it, or as well as naming that. */
export interface FileLoad {
  file: string;
  documentId: number;
  /** Zero-based. */
  line: number;
  character: number;
  target: string;
  targetId: number;
  /** A string holds its path, or part of that, as for a worker. */
  byPath: boolean;
  /** Not only its path stands there, but something that runs the file. */
  isCertain: boolean;
  /** Whoever gets what the file gives may take its default export, as `lazy(() => import('./page'))` does. */
  givesDefault: boolean;
}

/** What some files load. */
export const loadsFrom = (db: ScipDatabase, documentIds: readonly number[]): FileLoad[] =>
  readLoads(db, 'i.document_id = one.id', documentIds);

/** What loads some files. */
export const loadsOf = (db: ScipDatabase, documentIds: readonly number[]): FileLoad[] =>
  readLoads(db, 'i.target_id = one.symbol_id', documentIds);

const readLoads = (db: ScipDatabase, ofOne: string, documentIds: readonly number[]): FileLoad[] =>
  db
    .all<Omit<FileLoad, 'byPath' | 'isCertain' | 'givesDefault'> & { form: number }>(
      `SELECT d.relative_path AS file, i.document_id AS documentId, i.line, i.char AS character,
              t.relative_path AS target, t.id AS targetId, i.form
         FROM json_each(?) asked
         CROSS JOIN documents one ON one.id = asked.value
         CROSS JOIN imports i ON ${ofOne}
         CROSS JOIN documents d ON d.id = i.document_id
         CROSS JOIN documents t ON t.symbol_id = i.target_id
        WHERE i.form IN (${LOADING})
        ORDER BY d.relative_path, i.line, i.char, t.relative_path`,
      JSON.stringify(documentIds),
    )
    .map(({ form, ...load }) => ({
      ...load,
      byPath: form === NAMES_PATH || form === RUNS_PATH || form === GIVES_PATH,
      isCertain: form !== NAMES_PATH,
      givesDefault: form === IMPORT_CALL || form === GIVES_PATH,
    }));

/** The files that a file passes on as a whole with `export * from`. */
export const passedOnBy = (db: ScipDatabase, documentId: number): number[] =>
  readPassedOn(
    db,
    `SELECT t.id FROM imports i CROSS JOIN documents t ON t.symbol_id = i.target_id WHERE i.document_id = ?`,
    documentId,
  );

/** The files that pass on a file as a whole. */
export const passingOn = (db: ScipDatabase, documentId: number): number[] =>
  readPassedOn(
    db,
    `SELECT i.document_id AS id FROM documents t CROSS JOIN imports i ON i.target_id = t.symbol_id WHERE t.id = ?`,
    documentId,
  );

const readPassedOn = (db: ScipDatabase, select: string, documentId: number): number[] =>
  db.all<{ id: number }>(`${select} AND i.form = ${REEXPORT_ALL} ORDER BY i.id`, documentId).map(({ id }) => id);

interface ImportRow {
  file: string;
  line: number;
  form: number;
  typesOnly: number;
  leads: number;
  target: string | null;
  specifier: string;
  /** Paths looked at, one on each line: after `+` those that are there, after `-` those that are not. */
  probed: string | null;
}

function readImports(db: ScipDatabase, where: string, parameters: readonly string[]): FileImport[] {
  return db
    .all<ImportRow>(
      `SELECT d.relative_path AS file, i.line, i.form, i.types_only AS typesOnly, i.leads,
              t.relative_path AS target, i.specifier, i.probed
         FROM imports i
         JOIN documents d ON d.id = i.document_id
         LEFT JOIN documents t ON t.symbol_id = i.target_id
        WHERE ${where} AND i.form NOT IN ${BY_PATH}
        ORDER BY i.id`,
      ...parameters,
    )
    .map(importOf);
}

export function importOf({ file, line, form, typesOnly, leads, target, specifier, probed }: ImportRow): FileImport {
  const destination = DESTINATIONS[leads]!;
  return {
    file,
    line,
    form: FORMS[form]!,
    typesOnly: typesOnly === 1,
    destination,
    target,
    specifier,
    ...(destination === 'nowhere' ? { missing: missingPaths(probed ?? '') } : {}),
  };
}

const missingPaths = (probed: string): string[] =>
  probed.split('\n').flatMap((line) => (line.startsWith('-') ? [line.slice(1)] : []));
