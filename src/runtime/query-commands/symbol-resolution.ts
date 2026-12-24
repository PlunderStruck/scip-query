import type { ScipDatabase } from '../../storage/db.js';
import { librarySymbols, nearestSymbolNames, resolveSymbol } from '../../symbols/symbol-lookup.js';
import { lookupName, nameInFile } from '../../symbols/symbol-parser.js';
import type { SymbolMatch, SymbolResolution } from '../../domain/types.js';
import { displayLine } from '../render.js';

export { withSymbolResolutionJson } from '../../queries/navigation/code-result-json.js';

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
  return noMatchMessage(query, nearestSymbolNames(db, query, 5));
}

export function noMatchMessage(query: string, suggestions: readonly string[]): string {
  const base = `No definition matched '${query}'.`;
  return suggestions.length > 0 ? `${base} Suggestions: ${suggestions.join(', ')}` : base;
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
