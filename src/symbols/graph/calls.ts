import type { ScipDatabase } from '../../storage/db.js';
import type { SymbolMatch } from '../../domain/types.js';
import { createPerDbCache } from '../../storage/per-db-cache.js';
import { SQLITE_PARAM_BATCH_SIZE } from '../../storage/scip-mentions.js';
import type { UseForm } from '../../storage/occurrence-blobs.js';
import { documentUses, symbolReferences, type SymbolReference } from '../references/symbol-references.js';
import { dispatchDeclarations } from './dispatch-declarations.js';

/**
 * How a call edge is known. `scip-occurrence` is the compiler's own binding at
 * the call. `scip-declaration` is bound to an interface or base member, which
 * does not say which implementation runs.
 */
export type CallEvidence = 'scip-occurrence' | 'scip-declaration';

export interface CalleeRow {
  symbol: string;
  file: string;
  source: CallEvidence;
  /** Zero-based line of the call. */
  line: number;
  /** Set when the edge is a rendered component element rather than a call expression. */
  kind?: 'jsx-render';
}

export interface CallerRow {
  /** Enclosing declaration, or the file path for module-level code. */
  symbol: string;
  file: string;
  source: CallEvidence;
  /** Zero-based line of the first use. */
  line: number;
  /** False when the caller only passes the target on or names it. */
  invokes: boolean;
}

/** Forms that run the target, as opposed to naming, importing or passing it. */
export function isInvocation(form: UseForm): boolean {
  return form === 'call' || form === 'construct' || form === 'render';
}

/**
 * Who uses each symbol. A caller is the innermost declaration around the use,
 * or the file itself for module-level code such as tests and scripts.
 */
export function callerRows(db: ScipDatabase, symbols: readonly SymbolMatch[]): Map<number, CallerRow[]> {
  const references = symbolReferences(db, symbols);
  const declarations = new Map(symbols.map((symbol) => [symbol.symbolId, dispatchDeclarations(db, symbol)]));
  const throughDeclarations = symbolReferences(db, uniqueSymbols([...declarations.values()].flat()));
  const result = new Map<number, CallerRow[]>();
  for (const target of symbols) {
    const rows = new Map<string, CallerRow>();
    for (const reference of references.get(target.symbolId) ?? []) {
      if (reference.owner?.symbolId !== target.symbolId) addCaller(rows, reference, 'scip-occurrence');
    }
    for (const declaration of declarations.get(target.symbolId) ?? []) {
      for (const reference of throughDeclarations.get(declaration.symbolId) ?? []) {
        if (isInvocation(reference.form) && reference.owner?.symbolId !== target.symbolId)
          addCaller(rows, reference, 'scip-declaration');
      }
    }
    result.set(target.symbolId, [...rows.values()]);
  }
  return result;
}

/** Keeps one row per caller, preferring an invocation over a use that only passes the target on. */
function addCaller(
  rows: Map<string, CallerRow>,
  { form, file, line, owner }: SymbolReference,
  source: CallEvidence,
): void {
  if (form === 'import' || form === 'export') return;
  const symbol = owner?.symbol ?? file;
  const known = rows.get(symbol);
  const invokes = isInvocation(form);
  if (!known || (invokes && !known.invokes)) rows.set(symbol, { symbol, file, line, source, invokes });
}

function uniqueSymbols(symbols: readonly SymbolMatch[]): SymbolMatch[] {
  return [...new Map(symbols.map((symbol) => [symbol.symbolId, symbol])).values()];
}

/** What each definition calls, one row per call. */
export function calleeRows(db: ScipDatabase, definitions: readonly SymbolMatch[]): Map<number, CalleeRow[]> {
  const result = new Map<number, CalleeRow[]>(definitions.map(({ symbolId }) => [symbolId, []]));
  const byDocument = new Map<number, Set<number>>();
  for (const definition of definitions) {
    const requested = byDocument.get(definition.documentId) ?? new Set();
    requested.add(definition.symbolId);
    byDocument.set(definition.documentId, requested);
  }
  const calls: { caller: number; symbol: string; line: number; form: UseForm }[] = [];
  for (const [documentId, requested] of byDocument) {
    for (const { symbol, line, form, owner } of documentUses(db, documentId)) {
      if (!isInvocation(form) || !owner || !requested.has(owner.symbolId) || owner.symbol === symbol) continue;
      calls.push({ caller: owner.symbolId, symbol, line, form });
    }
  }
  const declarations = projectDeclarations(
    db,
    calls.map((call) => call.symbol),
  );
  for (const { caller, symbol, line, form } of calls) {
    const declaration = declarations.get(symbol);
    if (!declaration) continue;
    result.get(caller)!.push({
      symbol,
      file: declaration.file,
      line,
      // An interface member names what is called but not which implementation runs.
      source: declaration.interfaceMember ? 'scip-declaration' : 'scip-occurrence',
      ...(form === 'render' ? { kind: 'jsx-render' as const } : {}),
    });
  }
  return result;
}

/** A binding to an implementation settles what runs. Anything else names a candidate. */
export function calleeEvidenceStrength(source: CallEvidence): 'exact' | 'candidate' {
  return source === 'scip-occurrence' ? 'exact' : 'candidate';
}

interface ProjectDeclaration {
  file: string;
  interfaceMember: boolean;
}

const PROJECT_DECLARATIONS = createPerDbCache<string, ProjectDeclaration | null>();

/** Declaring project file per symbol; symbols from packages map to null. */
function projectDeclarations(db: ScipDatabase, symbols: readonly string[]): Map<string, ProjectDeclaration | null> {
  const missing = [...new Set(symbols)].filter((symbol) => !PROJECT_DECLARATIONS.has(db, symbol));
  const found = new Map<string, ProjectDeclaration>();
  for (let offset = 0; offset < missing.length; offset += SQLITE_PARAM_BATCH_SIZE) {
    const batch = missing.slice(offset, offset + SQLITE_PARAM_BATCH_SIZE);
    const interfaces = interfaceSymbols(
      db,
      batch.flatMap((symbol) => owningType(symbol) ?? []),
    );
    for (const row of db.all<{ symbol: string; file: string }>(
      `SELECT DISTINCT gs.symbol, d.relative_path AS file
         FROM global_symbols gs
         JOIN mentions m ON m.symbol_id = gs.id AND m.role = 1
         JOIN chunks c ON c.id = m.chunk_id
         JOIN documents d ON d.id = c.document_id
        WHERE gs.symbol IN (${batch.map(() => '?').join(',')})`,
      ...batch,
    )) {
      const type = owningType(row.symbol);
      found.set(row.symbol, { file: row.file, interfaceMember: type !== null && interfaces.has(type) });
    }
  }
  return new Map(
    symbols.map((symbol) => [symbol, PROJECT_DECLARATIONS.get(db, symbol, () => found.get(symbol) ?? null)]),
  );
}

function owningType(symbol: string): string | null {
  const end = symbol.lastIndexOf('#', symbol.length - 2);
  return end === -1 ? null : symbol.slice(0, end + 1);
}

function interfaceSymbols(db: ScipDatabase, types: readonly string[]): Set<string> {
  const unique = [...new Set(types)];
  if (unique.length === 0) return new Set();
  return new Set(
    db
      .all<{ symbol: string }>(
        `SELECT symbol FROM global_symbols
          WHERE symbol IN (${unique.map(() => '?').join(',')}) AND documentation LIKE ?`,
        ...unique,
        '```ts\ninterface %',
      )
      .map((row) => row.symbol),
  );
}
