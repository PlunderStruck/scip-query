/** What others get of a file without naming it: its default export, or all that it holds. */
import type { ScipDatabase } from '../storage/db.js';
import { classifyFile } from '../domain/file-kind.js';
import { loadsOf, passedOnBy, passingOn, type FileLoad } from '../storage/file-imports.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { placeOfSymbol } from './place-contents.js';
import type { Place } from './places.js';
import { declarationsNamed, symbolsById } from './symbol-lookup.js';
import type { Site } from './place-users.js';
import { isFile } from './symbol-parser.js';
import { documentUses, symbolReferences, type DocumentUse } from './symbol-references.js';

/** `defn_enclosing_ranges.exported` of a default export. */
const BY_DEFAULT = 2;

/** Of some symbols, those that their file exports by default. */
export const defaultsAmong = (db: ScipDatabase, symbols: readonly number[]): Set<number> =>
  new Set(
    db
      .all<{ id: number }>(
        `SELECT symbol_id AS id FROM defn_enclosing_ranges
          WHERE symbol_id IN (SELECT value FROM json_each(?)) AND exported = ${BY_DEFAULT}`,
        JSON.stringify(symbols),
      )
      .map(({ id }) => id),
  );

/** What a file exports of others by name. */
const exportedFrom = (db: ScipDatabase, documentId: number): string[] =>
  documentUses(db, documentId).flatMap(({ form, symbol }) => (form === 'export' ? symbol : []));

const DEFAULTS = createPerDbCache<number, Place | null>();

/** What a file exports by default, also when another file declares that, as with `export { default } from './page'`. */
const defaultOf = (db: ScipDatabase, documentId: number): Place | null =>
  DEFAULTS.get(db, documentId, () => {
    const [first] = db.all<{ id: number }>(
      `SELECT symbol_id AS id FROM defn_enclosing_ranges
        WHERE exported = ${BY_DEFAULT} AND (document_id = ? OR symbol_id IN (SELECT value FROM json_each(?)))
        ORDER BY document_id != ?`,
      documentId,
      JSON.stringify([...db.symbolIds(exportedFrom(db, documentId)).values()]),
      documentId,
    );
    const match = first && symbolsById(db, [first.id]).get(first.id);
    return match ? placeOfSymbol(db, match) : null;
  });

/** The default export that a load passes on, unless the code around it names what it wants of the file. */
export function givenBy(db: ScipDatabase, load: FileLoad, around: readonly DocumentUse[]): Place | null {
  const given = load.givesDefault ? defaultOf(db, load.targetId) : null;
  if (!given) return null;
  const names = new Set(around.flatMap(({ symbol }) => (isFile(symbol) ? [] : symbol)));
  const named = declarationsNamed(db, [...names]);
  return [...named.values()].some(({ relativePath: file }) => file === load.target || file === given.file)
    ? null
    : given;
}

/** All that a file holds goes somewhere: `register(handlers)` after `import * as handlers`, or by a path that is put together. */
interface WholeUse extends Site {
  relationship: 'use' | 'load';
}

const WHOLE_USES = createPerDbCache<number, readonly WholeUse[]>();

export const wholeUses = (db: ScipDatabase, documentId: number): readonly WholeUse[] =>
  WHOLE_USES.get(db, documentId, () => {
    const [file] = db.all<{ symbolId: number; symbol: string }>(
      `SELECT g.id AS symbolId, g.symbol FROM documents d JOIN global_symbols g ON g.id = d.symbol_id
        WHERE d.id = ? AND EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = g.id AND m.role = 0)`,
      documentId,
    );
    const handedOn = file ? symbolReferences(db, [file]).get(file.symbolId)! : [];
    return [
      ...handedOn.flatMap((use) => (use.form === 'reference' ? { ...use, relationship: 'use' as const } : [])),
      ...loadsOf(db, [documentId]).flatMap((load) =>
        load.byPath && load.givesDefault ? { ...load, relationship: 'load' as const } : [],
      ),
    ];
  });

/** Some files that pass on what another one exports, with all that pass on theirs. */
export const withThosePassingOn = (db: ScipDatabase, documentIds: readonly number[]): number[] =>
  withFurther(documentIds, (one) => passingOn(db, one));

function withFurther(first: readonly number[], next: (one: number) => readonly number[]): number[] {
  const all = new Set(first);
  for (const one of all) for (const further of next(one)) all.add(further);
  return [...all];
}

const UNNAMED = createPerDbCache<number, readonly Place[]>();

/**
 * What a file exports, also from other files, and only tests use by its name. Whoever gets all of the file may run it.
 */
export const unnamedExports = (db: ScipDatabase, documentId: number): readonly Place[] =>
  UNNAMED.get(db, documentId, () => {
    const files = withFurther([documentId], (one) => passedOnBy(db, one));
    const rows = db.all<{ id: number; user: string | null }>(
      `WITH given AS (
         SELECT symbol_id FROM defn_enclosing_ranges WHERE document_id = ? AND exported = ${BY_DEFAULT}
         UNION
         SELECT symbol_id FROM defn_enclosing_ranges
          WHERE document_id IN (SELECT value FROM json_each(?)) AND exported > 0 AND exported != ${BY_DEFAULT}
         UNION
         SELECT symbol_id FROM defn_enclosing_ranges
          WHERE symbol_id IN (SELECT value FROM json_each(?)) AND exported > 0)
       SELECT DISTINCT given.symbol_id AS id, d.relative_path AS user
         FROM given
         LEFT JOIN mentions m ON m.symbol_id = given.symbol_id AND m.role = 0
         LEFT JOIN chunks c ON c.id = m.chunk_id
         LEFT JOIN documents d ON d.id = c.document_id`,
      documentId,
      JSON.stringify(files),
      JSON.stringify([...db.symbolIds(files.flatMap((one) => exportedFrom(db, one))).values()]),
    );
    const named = new Set(rows.flatMap(({ id, user }) => (user !== null && classifyFile(user) !== 'test' ? id : [])));
    const others = [...new Set(rows.map(({ id }) => id))].filter((id) => !named.has(id));
    return [...symbolsById(db, others).values()].map((match) => placeOfSymbol(db, match));
  });
