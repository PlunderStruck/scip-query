import type { ScipDatabase } from '../storage/db.js';
import type { SymbolMatch } from '../domain/types.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { getSourceLines } from '../source/source-text.js';
import { chunkOccurrences, documentChunks } from '../storage/scip-occurrences.js';
import { leafName } from './symbol-parser.js';
import { findExactSymbolMatch, findExactSymbolMatches } from './symbol-lookup.js';
import { symbolReferences } from './symbol-references.js';

/**
 * Inherited declarations each class member can be called through, by symbol id.
 * `sink.write()` on a `Sink` binds to the interface, so callers of
 * `FileSink.write` are also found among the callers of `Sink.write`.
 */
export const dispatchDeclarations = (db: ScipDatabase, members: readonly SymbolMatch[]): RelatedDeclarations =>
  sameMembersIn(db, members, (type) => typesAbove(db, type));

/** The other way around: what classes and interfaces below its own declare for a member. */
export const dispatchImplementations = (db: ScipDatabase, members: readonly SymbolMatch[]): RelatedDeclarations =>
  sameMembersIn(db, members, (type) => typesBelow(db, type));

type RelatedDeclarations = ReadonlyMap<number, readonly SymbolMatch[]>;

function sameMembersIn(
  db: ScipDatabase,
  members: readonly SymbolMatch[],
  typesFrom: (type: string) => Iterable<string>,
): RelatedDeclarations {
  const spelled = new Map(
    members.map(({ symbolId, symbol }) => {
      const [own, forms] = memberForms(symbol);
      return [symbolId, own ? [...typesFrom(own)].map((type) => forms.map((form) => type + form)) : []];
    }),
  );
  const found = findExactSymbolMatches(db, [...new Set([...spelled.values()].flat(2))]);
  return new Map(
    [...spelled].map(([symbolId, types]) => [
      symbolId,
      types.flatMap((spellings) => spellings.map((spelling) => found.get(spelling)).find((match) => match) ?? []),
    ]),
  );
}

/** The type of a member, and every way another type may write the member down. */
function memberForms(symbol: string): [type: string | undefined, forms: readonly string[]] {
  if (!symbol.startsWith('scip-typescript ')) return [undefined, []];
  const [, own, member] = /^(.*#)((?:`[^`]+`|[\w$]+)(?:\(\+?\d*\))?\.)$/.exec(symbol) ?? [];
  if (!own || !member || member.startsWith('`<constructor>`')) return [undefined, []];
  const name = member.replace(/\(\+?\d*\)\.$|\.$/, '').replace(/^`<[gs]et>(.*)`$/, '$1');
  // What is a method here may be a property there that holds a function, and a property there two accessors here.
  return [own, [`${name}().`, `${name}.`, `\`<get>${name}\`().`, `\`<set>${name}\`().`]];
}

const PARENT_TYPES = createPerDbCache<string, readonly string[]>();

function typesAbove(db: ScipDatabase, type: string): Set<string> {
  const found = new Set(parentTypes(db, type));
  for (const parent of found) for (const other of parentTypes(db, parent)) found.add(other);
  found.delete(type);
  return found;
}

function typesBelow(db: ScipDatabase, type: string): Set<string> {
  const start = findExactSymbolMatch(db, type);
  const found = new Set([type]);
  for (let level = start ? [start] : []; level.length > 0; ) {
    level = derivedTypes(db, level).filter(({ symbol }) => !found.has(symbol));
    for (const { symbol } of level) found.add(symbol);
  }
  found.delete(type);
  return found;
}

/** Classes and interfaces that name one of these types in an `extends` or `implements` clause. */
function derivedTypes(db: ScipDatabase, parents: readonly SymbolMatch[]): SymbolMatch[] {
  const uses = symbolReferences(db, parents);
  const derived = new Map<string, SymbolMatch>();
  for (const { symbolId, symbol } of parents) {
    const name = leafName(symbol);
    for (const { owner, line } of uses.get(symbolId)!)
      if (owner?.symbol.endsWith('#') && inherits(db, owner, name, line)) derived.set(owner.symbol, owner);
  }
  return [...derived.values()];
}

function inherits(db: ScipDatabase, type: SymbolMatch, name: string, line: number): boolean {
  const { names, lastLine } = heritageOf(db, type);
  return line <= lastLine && names.has(name);
}

/** Types named in the `extends` and `implements` clauses of a class or interface. */
function parentTypes(db: ScipDatabase, symbol: string): readonly string[] {
  return PARENT_TYPES.get(db, symbol, () => {
    const type = findExactSymbolMatch(db, symbol);
    if (!type) return [];
    const { names, lastLine } = heritageOf(db, type);
    if (names.size === 0) return [];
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

/** The names behind `extends` and `implements`, without those between angle brackets, and the line the clauses end on. */
function heritageOf(
  db: ScipDatabase,
  { relativePath, startLine, endLine }: SymbolMatch,
): { names: ReadonlySet<string>; lastLine: number } {
  const lines = getSourceLines(db, relativePath);
  let head = '';
  let depth = 0;
  let line = startLine;
  for (; line <= endLine; line++) {
    const text = lines[line] ?? '';
    for (const [at, char] of [...text].entries()) {
      if (char === '{' && depth === 0) return { names: namesIn(head), lastLine: line };
      if (char === '<') depth++;
      else if (char === '>' && text[at - 1] !== '=') depth--;
      else if (depth === 0) head += char;
    }
    head += ' ';
  }
  return { names: namesIn(head), lastLine: Math.min(line, endLine) };
}

const namesIn = (head: string): ReadonlySet<string> =>
  new Set(/\b(?:extends|implements)\b(.*)/.exec(head)?.[1]?.match(/[\w$]+/g));
