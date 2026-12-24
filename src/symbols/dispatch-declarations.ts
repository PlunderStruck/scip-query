import type { ScipDatabase } from '../storage/db.js';
import type { SymbolMatch } from '../domain/types.js';
import { symbolsById } from './symbol-lookup.js';

type RelatedDeclarations = ReadonlyMap<number, readonly SymbolMatch[]>;

/**
 * Inherited declarations each class member can be called through, by symbol id.
 * `sink.write()` on a `Sink` binds to the interface, so callers of
 * `FileSink.write` are also found among the callers of `Sink.write`.
 */
export const dispatchDeclarations = (db: ScipDatabase, members: readonly SymbolMatch[]): RelatedDeclarations =>
  sameMembers(db, members, 'member_id', 'base_id');

/** The other way around: what classes and interfaces below its own declare for a member. */
export const dispatchImplementations = (db: ScipDatabase, members: readonly SymbolMatch[]): RelatedDeclarations =>
  sameMembers(db, members, 'base_id', 'member_id');

/** Lines that declare a member for one of these in a class inside a function, where it has no name others know. */
export const unnamedImplementations = (
  db: ScipDatabase,
  members: readonly SymbolMatch[],
): { file: string; line: number }[] =>
  db.all(
    `SELECT DISTINCT d.relative_path AS file, o.line FROM overrides o JOIN documents d ON d.id = o.document_id
      WHERE o.member_id = 0 AND o.base_id IN (SELECT value FROM json_each(?)) ORDER BY file, o.line`,
    JSON.stringify(members.map(({ symbolId }) => symbolId)),
  );

type Side = 'member_id' | 'base_id';

function sameMembers(db: ScipDatabase, members: readonly SymbolMatch[], from: Side, to: Side): RelatedDeclarations {
  const pairs = db.all<{ asked: number; found: number }>(
    `WITH RECURSIVE same(asked, found) AS (
       SELECT value, value FROM json_each(?)
       UNION
       SELECT asked, o.${to} FROM same JOIN overrides o ON o.${from} = found WHERE o.${to} <> 0
     )
     SELECT asked, found FROM same WHERE found <> asked`,
    JSON.stringify(members.map(({ symbolId }) => symbolId)),
  );
  const matches = symbolsById(db, [...new Set(pairs.map(({ found }) => found))]);
  const result = new Map<number, Map<string, SymbolMatch>>(members.map(({ symbolId }) => [symbolId, new Map()]));
  for (const { asked, found } of pairs) {
    const match = matches.get(found);
    // Reading and writing a property are one member.
    if (match) result.get(asked)!.set(match.symbol.replace(/`<[gs]et>(.*)`\(\)\.$/, '$1.'), match);
  }
  return new Map([...result].map(([asked, found]) => [asked, [...found.values()]]));
}
