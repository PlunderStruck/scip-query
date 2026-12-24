import type { SymbolMatch } from '../../domain/types.js';
import { fileAt, filesAt, filesCalled } from '../../storage/scip-documents.js';
import type { ScipDatabase } from '../../storage/db.js';
import { nearestSymbolNames, resolveSymbol } from '../../symbols/symbol-lookup.js';

type Target = { files: readonly string[] } | { symbol: SymbolMatch };

/**
 * What a command is asked about. A path beats a symbol, and a symbol beats a
 * file that merely has its name.
 */
export function resolveTarget(db: ScipDatabase, text: string): Target | null {
  const files = filesAt(db, text);
  if (files.length > 0) return { files };
  const { match } = resolveSymbol(db, text);
  if (match) return { symbol: match };
  const called = filesCalled(db, text);
  return called.length > 0 ? { files: called } : null;
}

/** The one file a command is asked about. A symbol stands for the file that declares it. */
export function resolveFile(db: ScipDatabase, text: string): string {
  const target = resolveTarget(db, text);
  if (target && 'symbol' in target) return target.symbol.relativePath;
  if (target?.files.length === 1) return target.files[0]!;
  const file = target && fileAt(db, text);
  if (file) return file;
  const names = nearestSymbolNames(db, text, 5);
  throw new Error(
    `No indexed file matches '${text}'.${names.length > 0 ? ` Symbols with a similar name: ${names.join(', ')}` : ''}`,
  );
}
