import Database from 'better-sqlite3';
import { lookupName } from '../domain/scip-symbol.js';
import { INDEX_RECORD_TABLES } from '../storage/index-record.js';
import { renumberChunk } from '../storage/occurrence-blobs.js';
import { symbolHash } from '../storage/symbol-hash.js';
import type { DeclaredSymbol, DocumentImport, DocumentRows } from './document-rows.js';
import { closeSharedDatabase } from './index-store.js';

/**
 * Replaces documents of an index in one transaction. Readers keep seeing the
 * index as it was until {@link finish}, and a crash leaves it that way.
 */
export class IndexEditor {
  readonly db: Database.Database;
  private readonly statements: Statements;
  private nextDocument: number;
  private nextChunk: number;
  private nextSymbol: number;
  private readonly indexed = new Set<string>();
  private readonly removed = new Set<string>();
  /** Symbols some removed row mentioned, which may have no mention left. */
  private readonly touched = new Set<number>();
  /** Imports of new documents, whose targets may not be written yet. */
  private readonly imports: { document: number; imports: readonly DocumentImport[] }[] = [];

  /** `published` indexes have readers. A new one, fresh from the engine, only has its writer. */
  constructor(
    path: string,
    readonly published: boolean,
  ) {
    this.db = new Database(path);
    // Loses at most the newest edits in a power cut, never the file.
    this.db.pragma(`synchronous = ${published ? 'NORMAL' : 'OFF'}`);
    if (published) this.keepLog();
    else this.db.pragma('journal_mode = MEMORY');
    this.db.pragma('foreign_keys = OFF');
    this.db.pragma('busy_timeout = 30000');
    this.db.pragma('cache_size = -65536');
    this.db.exec('BEGIN IMMEDIATE');
    if (!published) this.db.exec(INDEX_RECORD_TABLES);
    this.statements = prepareStatements(this.db);
    this.nextDocument = this.lastId('documents') + 1;
    this.nextChunk = this.lastId('chunks') + 1;
    this.nextSymbol = this.lastId('global_symbols') + 1;
  }

  /**
   * With a log beside the file a commit does not wait for readers. An update
   * that was killed while it swapped the file can leave one without. Readers
   * may prevent the change, and then the next update tries again.
   */
  private keepLog(): void {
    this.db.pragma('busy_timeout = 0');
    try {
      this.db.pragma('journal_mode = WAL');
    } catch {
      // Being read.
    }
  }

  /** Write a document another indexer produced, in place of what the index said of the file. */
  replace(document: DocumentRows): void {
    this.take(document.path);
    this.indexed.add(document.path);
    const { documentRow, body, chunk, mention, declare } = this.statements;
    const ids = document.symbols.map((symbol, index) => {
      const declared = document.declared[index];
      const columns = symbolColumns(lookupName(symbol), declared);
      const id = this.symbolId(symbol, columns);
      if (declared) declare.run(...columns, id);
      return id;
    });
    const documentId = this.nextDocument++;
    const own = document.own === null ? null : ids[document.own];
    documentRow.run(documentId, document.path, document.language, null, null, own, null, null, null);
    if (document.imports.length) this.imports.push({ document: documentId, imports: document.imports });
    const { bodies } = document;
    for (let at = 0; at < bodies.length; at += 5)
      body.run(
        documentId,
        ids[bodies[at]!],
        bodies[at + 1],
        bodies[at + 2],
        bodies[at + 3],
        bodies[at + 4],
        null,
        null,
      );
    document.chunks.forEach(({ startLine, endLine, occurrences, mentions }, index) => {
      const chunkId = this.nextChunk++;
      chunk.run(
        chunkId,
        documentId,
        index,
        startLine,
        endLine,
        renumberChunk(occurrences, (at) => ids[at]!),
      );
      for (let at = 0; at < mentions.length; at += 2) mention.run(chunkId, ids[mentions[at]!], mentions[at + 1]);
    });
  }

  /**
   * Take over documents from another index database. Both number their symbols
   * independently, so every id is translated.
   */
  adopt(from: string, documents: 'engine' | 'others'): void {
    const source = new Database(from, { readonly: true });
    try {
      const read = prepareReads(source);
      const idOf = this.translation(read);
      const rows = source
        .prepare(
          `SELECT id, relative_path AS path, language, hash, face, symbol_id AS symbol, loose, settings, made FROM documents
           WHERE hash IS ${documents === 'engine' ? 'NOT NULL' : 'NULL'}`,
        )
        .all() as DocumentRow[];
      for (const row of rows) this.adoptDocument(row, read, idOf);
    } finally {
      source.close();
    }
  }

  /** The number a symbol of another index database has in this one. */
  private translation(read: Reads): (id: number) => number {
    const ids = new Map<number, number>();
    return (id) => {
      let known = ids.get(id);
      if (known === undefined) {
        const [symbol, ...declared] = read.symbol.get(id) as [string, ...SymbolColumns];
        known = this.symbolId(symbol, declared);
        ids.set(id, known);
      }
      return known;
    };
  }

  private adoptDocument(row: DocumentRow, read: Reads, idOf: (id: number) => number): void {
    this.take(row.path);
    this.indexed.add(row.path);
    const documentId = this.nextDocument++;
    const { path, language, hash, face, symbol, loose, settings, made } = row;
    this.statements.documentRow.run(
      documentId,
      path,
      language,
      hash,
      face,
      symbol && idOf(symbol),
      loose,
      settings,
      made,
    );
    this.adoptRows(row, documentId, read, idOf);
    this.adoptChunks(row, documentId, read, idOf);
  }

  private adoptRows(row: DocumentRow, documentId: number, read: Reads, idOf: (id: number) => number): void {
    const { body, functionRow, keyedCall, importRow, override, fill, relay } = this.statements;
    const idIfAny = (id: number | null): number | null => id && idOf(id);
    for (const [symbol, ...range] of read.bodies.all(row.id) as number[][])
      body.run(documentId, idOf(symbol!), ...range);
    for (const [symbol, ...rest] of read.functions.all(row.id) as [number | null, ...unknown[]][])
      functionRow.run(documentId, idIfAny(symbol), ...rest);
    for (const call of read.keyedCalls.all(row.id) as unknown[][]) keyedCall.run(documentId, ...call);
    for (const [target, ...rest] of read.imports.all(row.id) as [number | null, ...unknown[]][])
      importRow.run(documentId, idIfAny(target), ...rest);
    for (const [base, member, line] of read.overrides.all(row.id) as [number, number, number][])
      override.run(idIfAny(base), idIfAny(member), documentId, line);
    for (const [base, value, ...at] of read.fills.all(row.id) as [number, number, ...number[]][])
      fill.run(idOf(base), idIfAny(value), documentId, ...at);
    for (const [base, ...at] of read.relays.all(row.id) as [number, ...number[]][])
      relay.run(idOf(base), documentId, ...at);
  }

  private adoptChunks(row: DocumentRow, documentId: number, read: Reads, idOf: (id: number) => number): void {
    const { chunk, mention, declare } = this.statements;
    for (const stored of read.chunks.all(row.id) as ChunkRow[]) {
      const chunkId = this.nextChunk++;
      const occurrences = renumberChunk(stored.occurrences, idOf);
      chunk.run(chunkId, documentId, stored.position, stored.startLine, stored.endLine, occurrences);
      for (const [symbol, role] of read.mentions.all(stored.id) as [number, number][]) {
        mention.run(chunkId, idOf(symbol), role);
        // The symbol may have been known here already, from a file that still says what it was before.
        if (role & DEFINITION) declare.run(...(read.symbol.get(symbol) as unknown[]).slice(1), idOf(symbol));
      }
    }
  }

  remove(path: string): void {
    if (this.take(path)) this.removed.add(path);
  }

  /** How many documents were written and dropped so far. */
  get replaced(): { indexed: number; removed: number } {
    return { indexed: this.indexed.size, removed: this.removed.size };
  }

  documentPaths(): string[] {
    return this.db.prepare('SELECT relative_path FROM documents').pluck().all() as string[];
  }

  /** Stop comparing this input of the index. */
  forgetFile(path: string): void {
    this.db.prepare('DELETE FROM project_files WHERE path = ?').run(path);
  }

  finish(): void {
    const moduleOf = this.db.prepare('SELECT symbol_id FROM documents WHERE relative_path = ?').pluck();
    for (const { document, imports } of this.imports)
      for (const { line, form, typesOnly, specifier, target } of imports)
        this.statements.importRow.run(
          document,
          target === null ? null : (moduleOf.get(target) ?? null),
          line,
          0,
          IMPORT_FORMS[form],
          Number(typesOnly),
          target === null ? LEADS_TO_PACKAGE : LEADS_TO_FILE,
          specifier,
          null,
        );
    const mentioned = this.db.prepare('SELECT 1 FROM mentions WHERE symbol_id = ? LIMIT 1').pluck();
    const defined = this.db.prepare('SELECT 1 FROM mentions WHERE symbol_id = ? AND role & 1 LIMIT 1').pluck();
    const drop = this.db.prepare('DELETE FROM global_symbols WHERE id = ?');
    for (const id of this.touched) {
      if (!mentioned.get(id)) drop.run(id);
      else if (!defined.get(id)) this.statements.undeclare.run(id);
    }
    this.db.exec('COMMIT');
  }

  /** Without {@link finish}, everything is undone. */
  close(): void {
    if (this.published) closeSharedDatabase(this.db);
    else this.db.close();
  }

  private lastId(table: string): number {
    return this.db.prepare(`SELECT coalesce(max(id), 0) FROM ${table}`).pluck().get() as number;
  }

  private symbolId(symbol: string, columns: SymbolColumns): number {
    const hash = symbolHash(symbol);
    const known = this.statements.findSymbol.get(hash, symbol) as number | undefined;
    if (known !== undefined) return known;
    this.statements.insertSymbol.run(this.nextSymbol, symbol, hash, ...columns);
    return this.nextSymbol++;
  }

  /** Delete a document's rows. Returns whether there was one. */
  private take(path: string): boolean {
    const id = this.db.prepare('SELECT id FROM documents WHERE relative_path = ?').pluck().get(path);
    if (id === undefined) return false;
    const mentions = this.db
      .prepare('SELECT DISTINCT m.symbol_id FROM chunks c JOIN mentions m ON m.chunk_id = c.id WHERE c.document_id = ?')
      .pluck();
    for (const symbol of mentions.all(id) as number[]) this.touched.add(symbol);
    this.db.prepare('DELETE FROM mentions WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id = ?)').run(id);
    this.db.prepare('DELETE FROM chunks WHERE document_id = ?').run(id);
    for (const table of [
      'defn_enclosing_ranges',
      'functions',
      'keyed_calls',
      'imports',
      'overrides',
      'fills',
      'relays',
    ])
      this.db.prepare(`DELETE FROM ${table} WHERE document_id = ?`).run(id);
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    return true;
  }
}

const DEFINITION = 1;
/** `imports.form` and `imports.leads`. */
const IMPORT_FORMS: Readonly<Record<DocumentImport['form'], number>> = { import: 0, 'dynamic-import': 3 };
const LEADS_TO_FILE = 0;
const LEADS_TO_PACKAGE = 1;

interface DocumentRow {
  id: number;
  path: string;
  language: string;
  hash: number | null;
  face: number | null;
  symbol: number | null;
  loose: string | null;
  settings: string | null;
  made: 1 | null;
}

interface ChunkRow {
  id: number;
  position: number;
  startLine: number;
  endLine: number;
  occurrences: Uint8Array;
}

/** What people call the symbol, and what its declaration says: documentation and enclosing symbol. */
type SymbolColumns = [string | null, string | null, string | null];

const symbolColumns = (name: string | null, declared: DeclaredSymbol | null | undefined): SymbolColumns => [
  name,
  declared?.documentation ?? null,
  declared?.enclosingSymbol ?? null,
];

const FUNCTION_COLUMNS =
  'name, start_line, start_char, end_line, end_char, traits, cyclomatic, cognitive, tokens, whole_hash, body_hash, shape_hash, points, sketch';
const KEYED_COLUMNS = 'start_line, start_char, end_line, end_char, name, key, hands';
const IMPORT_COLUMNS = 'line, char, form, types_only, leads, specifier, probed';
const FILL_COLUMNS = 'line, char, end_line, end_char';
const places = (columns: string): string => columns.replaceAll(/\w+/g, '?');

type Statements = ReturnType<typeof prepareStatements>;

const prepareStatements = (db: Database.Database) => ({
  documentRow: db.prepare(
    `INSERT INTO documents (id, relative_path, language, hash, face, symbol_id, loose, settings, made)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ),
  chunk: db.prepare(
    `INSERT INTO chunks (id, document_id, chunk_index, start_line, end_line, occurrences) VALUES (?, ?, ?, ?, ?, ?)`,
  ),
  mention: db.prepare('INSERT INTO mentions (chunk_id, symbol_id, role) VALUES (?, ?, ?)'),
  body: db.prepare(
    `INSERT INTO defn_enclosing_ranges (document_id, symbol_id, start_line, start_char, end_line, end_char, exported, runs)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ),
  functionRow: db.prepare(
    `INSERT INTO functions (document_id, symbol_id, ${FUNCTION_COLUMNS}) VALUES (?, ?, ${places(FUNCTION_COLUMNS)})`,
  ),
  keyedCall: db.prepare(`INSERT INTO keyed_calls (document_id, ${KEYED_COLUMNS}) VALUES (?, ${places(KEYED_COLUMNS)})`),
  importRow: db.prepare(
    `INSERT INTO imports (document_id, target_id, ${IMPORT_COLUMNS}) VALUES (?, ?, ${places(IMPORT_COLUMNS)})`,
  ),
  override: db.prepare('INSERT INTO overrides (base_id, member_id, document_id, line) VALUES (?, ?, ?, ?)'),
  fill: db.prepare(`INSERT INTO fills (base_id, value_id, document_id, ${FILL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`),
  relay: db.prepare('INSERT INTO relays (base_id, document_id, line, char) VALUES (?, ?, ?, ?)'),
  findSymbol: db.prepare('SELECT id FROM global_symbols WHERE hash = ? AND symbol = ?').pluck(),
  insertSymbol: db.prepare(
    `INSERT INTO global_symbols (id, symbol, hash, display_name, documentation, enclosing_symbol)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ),
  declare: db.prepare(
    'UPDATE global_symbols SET display_name = ?, documentation = ?, enclosing_symbol = ? WHERE id = ?',
  ),
  undeclare: db.prepare('UPDATE global_symbols SET documentation = NULL, enclosing_symbol = NULL WHERE id = ?'),
});

type Reads = ReturnType<typeof prepareReads>;

const prepareReads = (db: Database.Database) => ({
  symbol: db
    .prepare('SELECT symbol, display_name, documentation, enclosing_symbol FROM global_symbols WHERE id = ?')
    .raw(),
  bodies: db
    .prepare(
      `SELECT symbol_id, start_line, start_char, end_line, end_char, exported, runs FROM defn_enclosing_ranges
       WHERE document_id = ? ORDER BY id`,
    )
    .raw(),
  functions: db.prepare(`SELECT symbol_id, ${FUNCTION_COLUMNS} FROM functions WHERE document_id = ? ORDER BY id`).raw(),
  keyedCalls: db.prepare(`SELECT ${KEYED_COLUMNS} FROM keyed_calls WHERE document_id = ? ORDER BY id`).raw(),
  imports: db.prepare(`SELECT target_id, ${IMPORT_COLUMNS} FROM imports WHERE document_id = ? ORDER BY id`).raw(),
  overrides: db.prepare('SELECT base_id, member_id, line FROM overrides WHERE document_id = ?').raw(),
  fills: db.prepare(`SELECT base_id, value_id, ${FILL_COLUMNS} FROM fills WHERE document_id = ?`).raw(),
  relays: db.prepare('SELECT base_id, line, char FROM relays WHERE document_id = ?').raw(),
  chunks: db.prepare(
    `SELECT id, chunk_index AS position, start_line AS startLine, end_line AS endLine, occurrences FROM chunks
     WHERE document_id = ? ORDER BY chunk_index`,
  ),
  mentions: db.prepare('SELECT symbol_id, role FROM mentions WHERE chunk_id = ?').raw(),
});
