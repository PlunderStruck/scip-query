import type Database from 'better-sqlite3';
import { readIndexRecord } from '../../src/storage/index-record.js';
import { decodeOccurrences } from '../../src/storage/occurrence-blobs.js';
import { openIndexForReading } from '../../src/storage/open-index.js';

type Row = Record<string, unknown>;

export interface IndexContents {
  /** Everything the index says about each file, with symbols by name instead of by number. */
  documents: Record<string, unknown>;
  symbols: Record<string, unknown>;
  /** Files that matter to the whole project. */
  wide: unknown;
}

/**
 * What an index says, whatever numbers its rows have. Throws when the index
 * contradicts itself: rows nothing leads to, or numbers that lead nowhere.
 */
export function contentsOf(path: string): IndexContents {
  const db = openIndexForReading(path);
  try {
    return db.transaction(() => read(db))();
  } finally {
    db.close();
  }
}

/** The check of SQLite says nothing of rows in an index of some rows that should not be there. */
function checkPartialIndexes(db: Database.Database): void {
  for (const { name, tbl_name: table, sql } of rows(db, "SELECT * FROM sqlite_master WHERE type = 'index'")) {
    const [, condition] = / WHERE (.+)$/is.exec(String(sql)) ?? [];
    if (condition === undefined) continue;
    const count = (how: string): unknown =>
      db
        .prepare(`SELECT count(*) FROM ${String(table)} ${how} WHERE ${condition}`)
        .pluck()
        .get();
    const [inIndex, inTable] = [count(`INDEXED BY ${String(name)}`), count('NOT INDEXED')];
    if (inIndex !== inTable)
      throw new Error(`${String(name)} has ${String(inIndex)} rows instead of ${String(inTable)}.`);
  }
}

function read(db: Database.Database): IndexContents {
  const damage = db.pragma('integrity_check', { simple: true });
  if (damage !== 'ok') throw new Error(String(damage));
  checkPartialIndexes(db);

  const symbols = new Map<number, Row>();
  for (const { id, ...symbol } of rows(db, 'SELECT * FROM global_symbols')) symbols.set(id as number, symbol);
  const named = (id: unknown): string => {
    const symbol = symbols.get(id as number);
    if (!symbol) throw new Error(`No symbol has the number ${String(id)}.`);
    return symbol['symbol'] as string;
  };
  const maybeNamed = (id: unknown): string | null => (id === null ? null : named(id));

  const used = new Set<unknown>();
  const mentions = group(rows(db, 'SELECT * FROM mentions'), 'chunk_id');
  const chunks = group(rows(db, 'SELECT * FROM chunks ORDER BY chunk_index'), 'document_id');
  const bodies = group(rows(db, 'SELECT * FROM defn_enclosing_ranges ORDER BY id'), 'document_id');
  const functions = group(rows(db, 'SELECT * FROM functions ORDER BY id'), 'document_id');
  const keyed = group(rows(db, 'SELECT * FROM keyed_calls ORDER BY id'), 'document_id');
  const imports = group(rows(db, 'SELECT * FROM imports ORDER BY id'), 'document_id');
  const overrides = group(rows(db, 'SELECT * FROM overrides'), 'document_id');
  const documents: Record<string, unknown> = {};
  for (const { id, relative_path, symbol_id, ...document } of rows(db, 'SELECT * FROM documents')) {
    documents[relative_path as string] = {
      ...document,
      symbol: named(symbol_id),
      chunks: take(chunks, id).map(({ id: chunk, document_id: _, occurrences, ...span }) => ({
        ...span,
        occurrences: decodeOccurrences(occurrences as Uint8Array)?.map(({ symbol, ...place }) => ({
          ...place,
          symbol: typeof symbol === 'number' ? named(symbol) : symbol,
        })),
        mentions: take(mentions, chunk)
          .map(({ symbol_id: symbol, role }) => (used.add(symbol), `${named(symbol)} ${String(role)}`))
          .sort(),
      })),
      bodies: take(bodies, id).map(({ id: _, document_id: __, symbol_id: symbol, ...place }) => ({
        ...place,
        symbol: named(symbol),
      })),
      functions: take(functions, id).map(({ id: _, document_id: __, symbol_id: symbol, ...facts }) => ({
        ...facts,
        symbol: maybeNamed(symbol),
      })),
      keyed: take(keyed, id).map(({ id: _, document_id: __, ...call }) => call),
      imports: take(imports, id).map(({ id: _, document_id: __, target_id: target, ...facts }) => ({
        ...facts,
        target: maybeNamed(target),
      })),
      // Kept in the order of the numbers.
      overrides: take(overrides, id)
        .map(({ base_id: base, member_id: member, line }) => ({
          base: base === 0 ? null : named(base),
          member: member === 0 ? null : named(member),
          line,
        }))
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    };
  }
  for (const [table, left] of Object.entries({ mentions, chunks, bodies, functions, keyed, imports, overrides })) {
    if (left.size) throw new Error(`${table} has rows for ${[...left.keys()].join(', ')}, which do not exist.`);
  }
  const unused = [...symbols].filter(([id]) => !used.has(id)).map(([, { symbol }]) => symbol);
  if (unused.length) throw new Error(`Nothing mentions ${unused.join(', ')}.`);

  const { unlisted, speakers, engineInputs, settings, languages } = readIndexRecord(db)!;
  return {
    documents,
    symbols: Object.fromEntries([...symbols.values()].map((symbol) => [symbol['symbol'], symbol])),
    wide: {
      unlisted: [...unlisted].sort(),
      speakers,
      engineInputs: [...engineInputs].sort(),
      settings,
      languages: languages.map(({ language, failure, outdated }) => ({ language, failure, outdated })),
      files: rows(db, 'SELECT path, hash, size FROM project_files ORDER BY path'),
    },
  };
}

const rows = (db: Database.Database, sql: string): Row[] => db.prepare(sql).all() as Row[];

function group(all: Row[], key: string): Map<unknown, Row[]> {
  const groups = new Map<unknown, Row[]>();
  for (const row of all) groups.set(row[key], [...(groups.get(row[key]) ?? []), row]);
  return groups;
}

/** The rows of one group, which then is gone, so that what is left at the end belongs to nothing. */
function take(groups: Map<unknown, Row[]>, key: unknown): Row[] {
  const found = groups.get(key) ?? [];
  groups.delete(key);
  return found;
}
