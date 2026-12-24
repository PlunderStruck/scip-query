import type { ScipDatabase } from '../storage/db.js';
import type { SymbolMatch } from '../domain/types.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { getSourceLines } from '../source/source-text.js';
import { chunkOccurrences, documentChunks } from '../storage/scip-occurrences.js';
import { leafName } from './symbol-parser.js';
import { findExactSymbolMatch } from './symbol-lookup.js';

/**
 * Inherited declarations a class member can be called through. `sink.write()`
 * on a `Sink` binds to the interface, so callers of `FileSink.write` are also
 * found among the callers of `Sink.write`.
 */
export function dispatchDeclarations(db: ScipDatabase, member: SymbolMatch): readonly SymbolMatch[] {
  if (!member.symbol.startsWith('scip-typescript ')) return [];
  const type = /^(.*#)((?:`[^`]+`|[\w$]+)(?:\(\+?\d*\))?\.)$/.exec(member.symbol);
  if (!type || type[2]!.startsWith('`<constructor>`')) return [];
  return DECLARATIONS.get(db, member.symbol, () => {
    const name = type[2]!.replace(/\(\+?\d*\)\.$|\.$/, '');
    const found: SymbolMatch[] = [];
    const visited = new Set<string>();
    const pending = [type[1]!];
    for (let current = pending.pop(); current; current = pending.pop()) {
      for (const parent of parentTypes(db, current)) {
        if (visited.has(parent)) continue;
        visited.add(parent);
        pending.push(parent);
        // An interface may declare the member as a method or as a function-typed property.
        const match = findExactSymbolMatch(db, `${parent}${name}().`) ?? findExactSymbolMatch(db, `${parent}${name}.`);
        if (match) found.push(match);
      }
    }
    return found;
  });
}

const DECLARATIONS = createPerDbCache<string, readonly SymbolMatch[]>();
const PARENT_TYPES = createPerDbCache<string, readonly string[]>();

/** Types named in the `extends` and `implements` clauses of a class or interface. */
function parentTypes(db: ScipDatabase, symbol: string): readonly string[] {
  return PARENT_TYPES.get(db, symbol, () => {
    const type = findExactSymbolMatch(db, symbol);
    if (!type) return [];
    const lines = getSourceLines(db, type.relativePath);
    const header: string[] = [];
    for (let line = type.startLine; line <= type.endLine; line++) {
      const text = lines[line] ?? '';
      header.push(text);
      if (text.includes('{')) break;
    }
    const clause = /\b(?:extends|implements)\b([^{]*)/.exec(header.join('\n'))?.[1];
    if (!clause) return [];
    const names = new Set(clause.match(/[\w$]+/g));
    const lastLine = type.startLine + header.length - 1;
    const chunks = documentChunks(db, type.documentId, type.startLine, lastLine).map(({ chunkId }) => chunkId);
    const named = [...chunkOccurrences(db, chunks).values()].flatMap((occurrences) =>
      (occurrences ?? []).filter(
        ({ definition, startLine, symbol }) =>
          !definition &&
          startLine >= type.startLine &&
          startLine <= lastLine &&
          symbol.endsWith('#') &&
          names.has(leafName(symbol)),
      ),
    );
    return [...new Set(named.map(({ symbol: parent }) => parent))];
  });
}
