import { groupBy } from '../../domain/group-by.js';
import type { ScipDatabase } from '../../storage/db.js';
import { nameInFile } from '../../symbols/symbol-parser.js';

/** Something a part declares and others use. */
export interface MapOffer {
  name: string;
  file: string;
  /** Files outside the part that use it. */
  files: number;
}

/** Names kept for each part. */
const MOST_OFFERS = 20;

interface Offered {
  id: number;
  owner: string;
  users: number;
}

/** What each part declares and others use, most used first. Files in no part are no users. */
export function offersOf(db: ScipDatabase, partOf: (file: string) => string | null): Map<string, MapOffer[]> {
  const documents = db.all<{ id: number; path: string }>('SELECT id, relative_path AS path FROM documents');
  const paths = new Map(documents.map(({ id, path }) => [id, path]));
  const parts = new Map(documents.map(({ id, path }) => [id, partOf(path)]));
  const documentOf = new Map(
    db
      .all<{ id: number; document: number }>('SELECT id, document_id AS document FROM chunks')
      .map((one) => [one.id, one.document]),
  );
  const found = new Map<string, Offered[]>();
  // Millions of uses are read as one text for each symbol, because a row for each takes several times as long.
  for (const { id, owner, chunks } of db.all<{ id: number; owner: number; chunks: string | null }>(
    `SELECT r.symbol_id AS id, r.document_id AS owner,
            (SELECT group_concat(m.chunk_id) FROM mentions m WHERE m.symbol_id = r.symbol_id AND m.role IN (0, 2)) AS chunks
       FROM defn_enclosing_ranges r JOIN global_symbols g ON g.id = r.symbol_id
      WHERE r.exported IS NOT 0 AND g.enclosing_symbol IS NULL`,
  )) {
    const part = parts.get(owner)!;
    if (part === null || chunks === null) continue;
    const users = new Set(chunks.split(',').map((chunk) => documentOf.get(Number(chunk))!));
    let outside = 0;
    for (const user of users) if (![null, part].includes(parts.get(user)!)) outside += 1;
    if (outside === 0) continue;
    if (!found.has(part)) found.set(part, []);
    found.get(part)!.push({ id, owner: paths.get(owner)!, users: outside });
  }
  return new Map([...found].map(([part, offered]) => [part, mostUsed(db, offered)]));
}

function mostUsed(db: ScipDatabase, offered: Offered[]): MapOffer[] {
  const named = offered
    .sort((left, right) => right.users - left.users || (left.owner < right.owner ? -1 : 1))
    // An interface and a constant can share a name, so there may be twice as many symbols as names.
    .slice(0, 2 * MOST_OFFERS)
    .map(({ id, owner, users }) => ({ name: nameOf(db, id), file: owner, files: users }));
  return [...groupBy(named, ({ name, file }) => `${file} ${name}`).values()]
    .map(([first]) => first!)
    .slice(0, MOST_OFFERS);
}

const nameOf = (db: ScipDatabase, id: number): string =>
  nameInFile(db.get<{ symbol: string }>('SELECT symbol FROM global_symbols WHERE id = ?', id)!.symbol).replace(
    /\(\)$/,
    '',
  );
