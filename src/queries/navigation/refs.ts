import type { ScipDatabase } from '../../storage/db.js';
import type { SymbolMatch } from '../../domain/types.js';
import { getSourceLines } from '../../source/source-text.js';
import { looseUses } from '../../storage/loose-names.js';
import { componentMembers, componentUses } from '../../symbols/component-uses.js';
import {
  dispatchDeclarations,
  dispatchImplementations,
  unnamedImplementations,
} from '../../symbols/dispatch-declarations.js';
import { FileUsers } from '../../symbols/file-users.js';
import { placeOfSymbol } from '../../symbols/place-contents.js';
import { usersOf } from '../../symbols/place-users.js';
import { findFirstSymbolMatch, librarySymbols } from '../../symbols/symbol-lookup.js';
import { symbolReferences, type NamedSymbol, type SymbolReference } from '../../symbols/symbol-references.js';
import { isCallableSymbol, isFunctionLikeSymbol, lookupName, nameInFile } from '../../symbols/symbol-parser.js';

export interface RefResult {
  relativePath: string;
  line: number;
  /** The line itself, without the space around it. */
  code: string;
  evidence?: 'indexed-occurrence' | 'indexed-definition';
  /** How the line uses the symbol. */
  use?: SymbolReference['form'];
  /** Declaration around the use; absent at module level. */
  enclosing?: string;
}

/** Most informative use wins when one line holds several. */
const USE_PRIORITY: Readonly<Record<SymbolReference['form'], number>> = {
  call: 0,
  'super-call': 0,
  construct: 0,
  render: 0,
  decorator: 0,
  key: 1,
  reference: 1,
  qualifier: 1,
  type: 1,
  export: 2,
  import: 3,
};

/**
 * Every line that uses a symbol, in file and line order; a non-callable symbol's own definition is included.
 * A name only an installed package has stands for that package's symbol.
 */
export function refs(db: ScipDatabase, symbolPattern: string): RefResult[] {
  const match = findFirstSymbolMatch(db, symbolPattern);
  const target = match ?? librarySymbols(db, symbolPattern)[0];
  if (!target) return [];

  const rows = new Map<string, RefResult>();
  if (match && !isFunctionLikeSymbol(match.symbol)) {
    rows.set(`${match.relativePath}:${match.startLine}`, {
      relativePath: match.relativePath,
      line: match.startLine,
      code: codeAt(db, match.relativePath, match.startLine),
      evidence: 'indexed-definition',
    });
  }
  for (const row of referenceRows(db, target)) {
    const key = `${row.relativePath}:${row.line}`;
    if (!rows.has(key)) rows.set(key, row);
  }
  return [...rows.values()].sort((left, right) =>
    left.relativePath === right.relativePath ? left.line - right.line : left.relativePath < right.relativePath ? -1 : 1,
  );
}

/** Lines that run a symbol or hand it on with all of its file, without a name for it, such as `lazy(() => import('./page'))`. */
export function unnamedRefs(db: ScipDatabase, symbolPattern: string): RefResult[] {
  const match = findFirstSymbolMatch(db, symbolPattern);
  if (!match) return [];
  const place = placeOfSymbol(db, match);
  const uses = usersOf(db, [place]).get(place.id)!.uses;
  const rows = new FileUsers(db, [[place, uses]]).of(place, uses).map(({ site: { file, line } }) => ({
    relativePath: file,
    line,
    code: codeAt(db, file, line),
  }));
  return [...new Map(rows.map((row) => [`${row.relativePath}:${row.line}`, row])).values()];
}

const codeAt = (db: ScipDatabase, file: string, line: number): string => (getSourceLines(db, file)[line] ?? '').trim();

/**
 * Lines that call a method of the same name on a value whose type nothing tells, mostly in JavaScript.
 * They may use this one or another.
 */
export function possibleRefs(db: ScipDatabase, symbolPattern: string): { relativePath: string; line: number }[] {
  const symbol = findFirstSymbolMatch(db, symbolPattern)?.symbol;
  const name = symbol && isCallableSymbol(symbol) && nameInFile(symbol).includes('.') && lookupName(symbol);
  const uses = name ? [...looseUses(db, name), ...componentMembers(db, name)] : [];
  return uses.map(({ file, line }) => ({ relativePath: file, line }));
}

/** The same in components such as `Card.vue`, which the index has nothing of. Their text says what they import. */
export function componentRefs(db: ScipDatabase, symbolPattern: string): RefResult[] {
  const match = findFirstSymbolMatch(db, symbolPattern);
  return (match ? (componentUses(db, [match]).get(match.symbolId) ?? []) : []).map(
    ({ file, line, code, isImport }) => ({
      relativePath: file,
      line,
      code,
      use: isImport ? 'import' : 'reference',
    }),
  );
}

export interface RelatedMember {
  /** `null` in a class inside a function. */
  symbol: string | null;
  shortName: string;
  file: string;
  line: number;
  /** `above`: a base class or interface declares it too, and a use may go through that. `below`: something derived does. */
  place: 'above' | 'below';
  /** Lines that use it, which are not among those of the member itself. */
  uses: number;
}

/** The same member in the interfaces and classes above and below its own, the most used first. */
export function relatedMembers(db: ScipDatabase, symbolPattern: string): RelatedMember[] {
  const match = findFirstSymbolMatch(db, symbolPattern);
  if (!match) return [];
  const [above, below] = [dispatchDeclarations, dispatchImplementations].map(
    (related) => related(db, [match]).get(match.symbolId)!,
  ) as [readonly SymbolMatch[], readonly SymbolMatch[]];
  const uses = symbolReferences(db, [...above, ...below]);
  const describe =
    (place: RelatedMember['place']) =>
    (member: SymbolMatch): RelatedMember => ({
      symbol: member.symbol,
      shortName: nameInFile(member.symbol),
      file: member.relativePath,
      line: member.startLine,
      place,
      uses: new Set(uses.get(member.symbolId)!.map(({ file, line }) => `${file}:${line}`)).size,
    });
  const unnamed = unnamedImplementations(db, [match, ...below]).map(({ file, line }): RelatedMember => {
    return { symbol: null, shortName: lookupName(match.symbol) ?? '', file, line, place: 'below', uses: 0 };
  });
  return [...above.map(describe('above')), ...below.map(describe('below')), ...unnamed].sort(
    (left, right) => right.uses - left.uses,
  );
}

function referenceRows(db: ScipDatabase, target: NamedSymbol): RefResult[] {
  return symbolReferences(db, [target])
    .get(target.symbolId)!
    .sort((left, right) => USE_PRIORITY[left.form] - USE_PRIORITY[right.form])
    .map(({ file, line, form, owner }) => ({
      relativePath: file,
      line,
      code: codeAt(db, file, line),
      evidence: 'indexed-occurrence' as const,
      use: form,
      ...(owner ? { enclosing: nameInFile(owner.symbol) } : {}),
    }));
}
