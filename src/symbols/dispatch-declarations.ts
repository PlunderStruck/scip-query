/** What a member stands for in other classes and interfaces, and what a function or a property is given for. */
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import type { SymbolMatch } from '../domain/types.js';
import type { Place } from './places.js';
import { symbolsById } from './symbol-lookup.js';

export type RelatedSymbols = ReadonlyMap<number, readonly SymbolMatch[]>;

/**
 * Inherited declarations each class member can be called through, by symbol id.
 * `sink.write()` on a `Sink` binds to the interface, so callers of
 * `FileSink.write` are also found among the callers of `Sink.write`.
 */
export const dispatchDeclarations = (db: ScipDatabase, members: readonly SymbolMatch[]): RelatedSymbols =>
  related(db, members, DECLARED_BY);

/** The other way around: what classes and interfaces below its own declare for a member. */
export const dispatchImplementations = (db: ScipDatabase, members: readonly SymbolMatch[]): RelatedSymbols =>
  related(db, members, IMPLEMENTED_BY);

/** The same, and the properties that each of these fills, as `flip` does in `{ perform: flip }`: whoever calls one may run it. */
export const calledAs = (db: ScipDatabase, symbols: readonly SymbolMatch[]): RelatedSymbols =>
  related(db, symbols, CALLED_AS);

/** What may run when somebody calls each of these: members of classes behind it, and what fills it. */
export const runningFor = (db: ScipDatabase, symbols: readonly SymbolMatch[]): RelatedSymbols =>
  related(db, symbols, RUNNING_FOR);

export interface FillingCode {
  documentId: number;
  file: string;
  line: number;
  character: number;
}

/** Of what may run for each of these, the code that has no name of its own. */
export function codeRunningFor(db: ScipDatabase, symbols: readonly SymbolMatch[]): Map<number, FillingCode[]> {
  const rows = db.all<FillingCode & { asked: number }>(
    `WITH RECURSIVE ${RUNNING_FOR}
     SELECT DISTINCT asked, d.id AS documentId, d.relative_path AS file, f.line, f.char AS character
       FROM same CROSS JOIN fills f ON f.base_id = found AND f.value_id = 0 JOIN documents d ON d.id = f.document_id
      ORDER BY file, f.line, character`,
    JSON.stringify(symbols.map(({ symbolId }) => symbolId)),
  );
  const result = new Map<number, FillingCode[]>();
  for (const { asked, ...code } of rows) result.set(asked, [...(result.get(asked) ?? []), code]);
  return result;
}

/** With more members behind one than this, a call of it says little of any of them. */
const MANY = 10;
const HAS_MANY_BEHIND = createPerDbCache<number, boolean>();

/** Whether so many classes declare a member again that nobody can tell what a call of it runs, as with the `run` of every command. */
export const hasManyBehind = (db: ScipDatabase, { symbolId }: SymbolMatch): boolean =>
  HAS_MANY_BEHIND.get(db, symbolId, () => {
    const { found } = db.get<{ found: number }>(
      `WITH RECURSIVE behind(id) AS (
         SELECT ? UNION SELECT o.member_id FROM behind CROSS JOIN overrides o ON o.base_id = id WHERE o.member_id <> 0
         LIMIT ${MANY + 2}
       ) SELECT COUNT(*) AS found FROM behind`,
      symbolId,
    )!;
    return found > MANY + 1;
  });

/** The properties that the code at a place fills. */
export function filledBy(db: ScipDatabase, { documentId, startLine, startChar }: Place): SymbolMatch[] {
  const bases = db.all<{ id: number }>(
    'SELECT base_id AS id FROM fills WHERE document_id = ? AND +value_id = 0 AND line = ? AND char = ?',
    documentId,
    startLine,
    startChar,
  );
  const ids = bases.map(({ id }) => id);
  return [...symbolsById(db, ids).values()];
}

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

/** `same(asked, found)`: every symbol asked for, with all that the links lead to from it. */
const links = (...tables: readonly [table: string, from: string, to: string][]): string =>
  `same(asked, found) AS (
     SELECT value, value FROM json_each(?)
     ${tables.map(([table, from, to]) => `UNION SELECT asked, x.${to} FROM same CROSS JOIN ${table} x ON x.${from} = found WHERE x.${to} <> 0`).join('\n')}
   )`;

const DECLARED_BY = links(['overrides', 'member_id', 'base_id']);
const IMPLEMENTED_BY = links(['overrides', 'base_id', 'member_id']);
const CALLED_AS = links(['overrides', 'member_id', 'base_id'], ['fills', 'value_id', 'base_id']);
const RUNNING_FOR = links(['overrides', 'base_id', 'member_id'], ['fills', 'base_id', 'value_id']);

function related(db: ScipDatabase, symbols: readonly SymbolMatch[], same: string): RelatedSymbols {
  const pairs = db.all<{ asked: number; found: number }>(
    `WITH RECURSIVE ${same} SELECT asked, found FROM same WHERE found <> asked`,
    JSON.stringify(symbols.map(({ symbolId }) => symbolId)),
  );
  const matches = symbolsById(db, [...new Set(pairs.map(({ found }) => found))]);
  const result = new Map<number, Map<string, SymbolMatch>>(symbols.map(({ symbolId }) => [symbolId, new Map()]));
  for (const { asked, found } of pairs) {
    const match = matches.get(found);
    // Reading and writing a property are one member.
    if (match) result.get(asked)!.set(match.symbol.replace(/`<[gs]et>(.*)`\(\)\.$/, '$1.'), match);
  }
  return new Map([...result].map(([asked, found]) => [asked, [...found.values()]]));
}
