import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type Database from 'better-sqlite3';
import { isEngineSource } from '../platform/engine.js';
import type { IndexRecord } from '../storage/index-record.js';
import type { SourceScan } from './source-scan.js';

/** With more than this share of the documents to redo, indexing all of them is less work. */
const LARGEST_SHARE = 1 / 4;

/** `imports.form` of a string that holds a path, and `imports.leads` of an import of a package. */
const PATH_STRING = 5;
/** `imports.leads` of a path that a file puts together, `./pages/${name}`. */
const PUT_TOGETHER = 4;
const TO_PACKAGE = 1;

/** Hash of what other files can learn from each of these; 0 for one that cannot be read. */
type ReadFaces = (paths: readonly string[]) => Promise<number[]>;

/**
 * The documents whose rows can differ after an edit, or null when only a new
 * index of the whole project tells.
 *
 * What a file says about others can change only when it is edited itself, when
 * something it reaches through its imports looks different from outside, or
 * when one of its imports went `astray`: what it points at came or went.
 * Most edits stay inside function bodies, which nobody outside can see.
 */
export async function documentsToRedo(
  root: string,
  index: Database.Database,
  { speakers, unlisted }: IndexRecord,
  scan: SourceScan,
  astray: readonly string[],
  readFaces: ReadFaces,
): Promise<string[] | null> {
  const isDocument = (path: string): boolean => isEngineSource(path) || unlisted.includes(path);
  const edited = scan.edited.filter(isDocument);
  const removed = scan.removed.filter(isDocument);
  const most = LARGEST_SHARE * (index.prepare('SELECT count(*) FROM documents').pluck().get() as number);
  if (edited.length + removed.length > most) return null;

  const faceOf = index.prepare('SELECT face FROM documents WHERE relative_path = ?').pluck();
  const faces = await readFaces(edited);
  const before = edited.map((path) => faceOf.get(path) as number | undefined);
  const added = edited.filter((_, at) => before[at] === undefined);
  const turned = edited.filter((_, at) => before[at] !== undefined && before[at] !== faces[at]);
  const heardByAll = new Set(speakers.map(({ path }) => path));
  if ([...turned, ...removed].some((path) => heardByAll.has(path))) return null;

  const named = [
    ...astray,
    ...documentsNaming(index, [...added, ...removed]),
    ...documentsAsking(index, packagesAround(root, added, scan.listed)),
  ];
  const reached = documentsReaching(index, [...turned, ...removed, ...named], most);
  if (!reached) return null;
  const redo = new Set([...edited, ...reached]);
  for (const path of removed) redo.delete(path);
  // Files nobody listed are read the way the file that imports them is configured.
  if ([...redo].some((path) => unlisted.includes(path) && isEngineSource(path))) return null;
  return [...redo];
}

/** Documents with an import or a string whose last step is the name of one of these files, or that put a path together. */
function documentsNaming(index: Database.Database, files: readonly string[]): Set<string> {
  const found = new Set<string>();
  if (!files.length) return found;
  const names = new Set(files.flatMap((path) => lastSteps(path)));
  const rows = index
    .prepare(
      `SELECT d.relative_path, i.specifier, i.leads = ${PUT_TOGETHER} FROM imports i JOIN documents d ON d.id = i.document_id
        WHERE i.leads = ${PUT_TOGETHER} OR EXISTS (SELECT 1 FROM json_each(?) WHERE instr(i.specifier, value))`,
    )
    .raw()
    .iterate(JSON.stringify([...names])) as IterableIterator<[string, string, number]>;
  for (const [document, specifier, isPutTogether] of rows)
    if (isPutTogether || names.has(stem(specifier))) found.add(document);
  return found;
}

/**
 * Names of the project's packages that these files are in, followed by `#` for the paths a package gives
 * names of its own. Any file may be what such a name stands for.
 */
function packagesAround(root: string, files: readonly string[], listed: ReadonlySet<string>): string[] {
  const manifests = new Set<string>();
  for (const file of files)
    for (let folder = posix.dirname(file); ; folder = posix.dirname(folder)) {
      const manifest = posix.join(folder, 'package.json');
      if (listed.has(manifest)) manifests.add(manifest);
      if (folder === '.') break;
    }
  return manifests.size ? [...[...manifests].flatMap((path) => packageName(join(root, path)) ?? []), '#'] : [];
}

function packageName(manifest: string): string | null {
  try {
    const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
    return typeof name === 'string' && name ? name : null;
  } catch {
    return null;
  }
}

/** Documents that import one of these packages, or something in it. */
function documentsAsking(index: Database.Database, names: readonly string[]): string[] {
  if (!names.length) return [];
  return index
    .prepare(
      `SELECT DISTINCT d.relative_path FROM imports i JOIN documents d ON d.id = i.document_id
        WHERE i.form != ${PATH_STRING} AND EXISTS (SELECT 1 FROM json_each(?)
          WHERE i.specifier = value OR (instr(i.specifier, value) = 1 AND (value = '#' OR substr(i.specifier, length(value) + 1, 1) = '/')))`,
    )
    .pluck()
    .all(JSON.stringify(names)) as string[];
}

/** How a path can end that leads to the file: in its name, or for `a/index.ts` also in `a`, `.` or `..`. */
function lastSteps(path: string): string[] {
  const name = stem(path);
  const own = [name, name.replace(/\.(?:ios|android|native|web|d)$/, '')];
  return name === 'index' ? [...own, posix.basename(posix.dirname(path)), '.', '..', ''] : own;
}

const stem = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name === '.' || name === '..' ? name : name.replace(/\.(?:[cm]?[jt]sx?|json)$/, '');
};

/** The documents that import one of these, directly or through others, and these themselves. */
function documentsReaching(index: Database.Database, from: readonly string[], most: number): string[] | null {
  if (!from.length) return [];
  const reached = index
    .prepare(
      `WITH RECURSIVE reached(id) AS (
         SELECT id FROM documents WHERE relative_path IN (SELECT value FROM json_each(?))
         UNION
         SELECT i.document_id FROM reached
           JOIN documents d ON d.id = reached.id
           JOIN imports i ON i.target_id = d.symbol_id AND i.form != ${PATH_STRING})
       SELECT relative_path FROM reached JOIN documents USING (id) LIMIT ?`,
    )
    .pluck()
    .all(JSON.stringify(from), Math.ceil(most) + 1) as string[];
  return reached.length > most ? null : reached;
}

/**
 * Whether new rows for some documents, and none for removed ones, leave everything else as it is. Which
 * packages a project imports, and which files nobody listed, is a matter of the
 * whole project: a package may declare things for every file.
 */
export function standsAlone(
  index: Database.Database,
  part: Database.Database,
  redone: readonly string[],
  removed: readonly string[],
  { unlisted }: IndexRecord,
): boolean {
  const paths = JSON.stringify([...redone, ...removed]);
  const old = 'document_id IN (SELECT id FROM documents WHERE relative_path IN (SELECT value FROM json_each(?)))';
  const packages = `SELECT DISTINCT specifier FROM imports WHERE leads = ${TO_PACKAGE}`;
  const list = (db: Database.Database, sql: string, ...values: string[]): Set<string> =>
    new Set(
      db
        .prepare(sql)
        .pluck()
        .all(...values) as string[],
    );
  const written = list(part, 'SELECT relative_path FROM documents');
  // Documents that came out the same were not written, and import what they did before.
  const kept = JSON.stringify(redone.filter((path) => !written.has(path)));
  const now = new Set([...list(part, packages), ...list(index, `${packages} AND ${old}`, kept)]);
  const dropped = list(index, `${packages} AND ${old}`, paths);
  const doubtful = [...now].filter((name) => !dropped.has(name)).concat([...dropped].filter((name) => !now.has(name)));
  const elsewhere = index.prepare(
    `SELECT 1 FROM imports WHERE leads = ${TO_PACKAGE} AND specifier = ? AND NOT ${old} LIMIT 1`,
  );
  if (doubtful.some((name) => !elsewhere.get(name, paths))) return false;

  // A string with its path does not make a file part of the project. An import does.
  const targets = `SELECT DISTINCT t.relative_path FROM imports i JOIN documents t ON t.symbol_id = i.target_id
                    WHERE i.form != ${PATH_STRING} AND t.relative_path IN (SELECT value FROM json_each(?))`;
  const lost = list(index, `${targets} AND i.${old}`, JSON.stringify(unlisted), paths);
  if (!lost.size) return true;
  const stillThere = list(
    index,
    `${targets} AND NOT i.${old}`,
    JSON.stringify(unlisted),
    JSON.stringify([...written, ...removed]),
  );
  const symbols = list(
    part,
    `SELECT DISTINCT s.symbol FROM imports i JOIN global_symbols s ON s.id = i.target_id WHERE i.form != ${PATH_STRING}`,
  );
  const symbolOf = index
    .prepare(
      'SELECT symbol FROM global_symbols JOIN documents ON symbol_id = global_symbols.id WHERE relative_path = ?',
    )
    .pluck();
  return [...lost].every((path) => stillThere.has(path) || symbols.has(symbolOf.get(path) as string));
}
