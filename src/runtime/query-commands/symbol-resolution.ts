import type { ScipDatabase } from '../../storage/db.js';
import { librarySymbols, nearestNames, nothingFits, resolveSymbol } from '../../symbols/symbol-lookup.js';
import { lookupName, nameInFile } from '../../symbols/symbol-parser.js';
import type { SymbolMatch, SymbolResolution } from '../../domain/types.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayLine } from '../command-kit/render.js';

/** A result for other programs, after the symbol that the name was taken for and the others it could have meant. */
export function withSymbolResolutionJson(
  db: ScipDatabase,
  query: string,
  payload: unknown,
  key: string,
): Record<string, unknown> {
  const { match, candidates, total } = resolveSymbol(db, query);
  if (!match) {
    return {
      matched: false,
      suggestions: nearestNames(db, query, 5),
      ...(hasRows(payload) && { [key]: linesFromOne(payload) }),
    };
  }
  const place = ({ symbol, relativePath, startLine }: Pick<SymbolMatch, 'symbol' | 'relativePath' | 'startLine'>) => ({
    symbol,
    shortName: nameInFile(symbol),
    relativePath,
    startLine,
  });
  return {
    matched: true,
    resolved: linesFromOne(place(match)),
    otherMatches: linesFromOne(candidates.map(place)),
    totalMatches: total,
    [key]: linesFromOne(payload),
  };
}

/** `refs` also finds the uses of a symbol that comes from a package. */
const hasRows = (payload: unknown): boolean => Array.isArray(payload) && payload.length > 0;

/** Asking about something that does not exist is an error, unlike finding nothing about something that does. */
export function failIfUnknown(db: ScipDatabase, query: string): void {
  if (!resolveSymbol(db, query).match) process.exitCode = 1;
}

export function symbolResolutionBefore(db: ScipDatabase, query: string): void {
  const resolution = resolveSymbol(db, query);
  const rows = resolution.match ? symbolResolutionNoticeRows(query, resolution) : libraryNoticeRows(db, query);
  for (const row of rows) console.log(row);
}

function libraryNoticeRows(db: ScipDatabase, query: string): string[] {
  const [first, ...others] = librarySymbols(db, query);
  if (!first) return [];
  const packages = [...new Set(others.map(({ packageName }) => packageName))].filter(
    (name) => name !== first.packageName,
  );
  const also = packages.length > 0 ? ` Also in ${packages.join(', ')}: name one as <package>/${query}.` : '';
  return [`${nameInFile(first.symbol)} comes from ${first.packageName}. These are its uses here.${also}`, ''];
}

export function symbolResolutionEmptyMessage(
  db: ScipDatabase,
  query: string,
  fallback = 'No results found for resolved symbol.',
): string {
  if (resolveSymbol(db, query).match) return fallback;
  const [library] = librarySymbols(db, query);
  if (library)
    return `'${query}' comes from ${library.packageName}, whose source is not indexed. \`scip-query refs ${query}\` lists its uses here.`;
  return nothingFits(db, query);
}

function symbolResolutionNoticeRows(query: string, { match, candidates, total }: SymbolResolution): string[] {
  if (!match) return [];
  const line = Number(/:(\d+)(?:-\d+)?$/.exec(query)?.[1]) - 1;
  if (line >= 0) {
    if (line === match.startLine) return [];
    return [
      `Line ${displayLine(line)} is in ${nameInFile(match.symbol)}, which starts at line ${displayLine(match.startLine)}.`,
      '',
    ];
  }
  if (total <= 1) {
    const name = lookupName(match.symbol)?.toLowerCase();
    if (!name || query.toLowerCase().includes(name)) return [];
    return [`Nothing is called '${query}'. This is ${nameInFile(match.symbol)} (${match.relativePath}).`, ''];
  }
  const placed = ({ symbol, relativePath, startLine }: Pick<SymbolMatch, 'symbol' | 'relativePath' | 'startLine'>) =>
    `${nameInFile(symbol)} (${relativePath}:${displayLine(startLine)})`;
  return [
    `${total} definitions are called '${query}'. This is the one used most: ${placed(match)}.`,
    `Others: ${candidates.slice(0, 3).map(placed).join('; ')}. Put a folder, file or class in front to pick one: <place>/${query}`,
    '',
  ];
}
