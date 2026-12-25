import type { ScipDatabase } from '../../storage/db.js';
import { givenCalled, handedUnder, innerFunctions } from '../../symbols/place-lookup.js';
import { librarySymbols, nearestNames, nothingFits, resolveSymbol } from '../../symbols/symbol-lookup.js';
import { lookupName, nameInFile } from '../../symbols/symbol-parser.js';
import type { SymbolMatch, SymbolResolution } from '../../domain/types.js';
import type { Place } from '../../symbols/places.js';
import { keyedName } from '../../symbols/text-lookup.js';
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

/** Says what a name was taken for, when that is not plain from the name. */
export function symbolNotice(db: ScipDatabase, query: string): string[] {
  const resolution = resolveSymbol(db, query);
  return resolution.match ? choiceNotice(query, resolution) : libraryNotice(db, query);
}

/** Calls named besides the one that is shown, enough for every method of a route. */
const OTHERS = 6;

/** The same for a place, which may be code that only a text such as `router.post('/pay')` names. */
export function placeNotice(
  db: ScipDatabase,
  asked: string,
  { symbol, name, file, startLine }: { symbol: string | null; name: string; file: string; startLine: number },
): string[] {
  if (symbol !== null && resolveSymbol(db, asked).match) return symbolNotice(db, asked);
  const isShown = (one: Shown): boolean => one.file === file && one.startLine === startLine;
  const handed = handedUnder(db, asked);
  const shown = handed.find(({ place }) => isShown(place));
  // A text such as `/pay` in `@Post('/pay')` is no name of the method below it.
  if (symbol !== null && !shown) return symbolNotice(db, asked);
  const named: Shown[] = symbol === null ? [...givenCalled(db, asked), ...innerFunctions(db, asked)] : [];
  const others = [
    ...handed.filter(({ place }) => !isShown(place)).map(({ call, place }) => nameOf(place, call.name)),
    ...named.filter((one) => !isShown(one)).map((one) => nameOf(one)),
  ];
  const end = shown?.isEnd ? `'${asked}' ends in ${keyedName(shown.call.name, shown.call.key)}.` : '';
  if (others.length > 0 && name !== file) return [othersNotice(asked, end, others)];
  return end ? [end] : [];
}

function othersNotice(asked: string, end: string, others: readonly string[]): string {
  const start = end ? `${end} Others that fit` : `${others.length + 1} places fit '${asked}'. Others`;
  const rest = others.length > OTHERS ? `; ${others.length - OTHERS} more` : '';
  return `${start}: ${others.slice(0, OTHERS).join('; ')}${rest}. Name one like that, or by its file and line.`;
}

type Shown = Pick<Place, 'name' | 'file' | 'startLine'>;

/** `Members.pay() (src/members.ts:12, @Post)` */
const nameOf = ({ name, file, startLine }: Shown, call = ''): string =>
  `${name} (${file}:${displayLine(startLine)}${call.startsWith('@') ? `, ${call}` : ''})`;

function libraryNotice(db: ScipDatabase, query: string): string[] {
  const [first, ...others] = librarySymbols(db, query);
  if (!first) return [];
  const packages = [...new Set(others.map(({ packageName }) => packageName))].filter(
    (name) => name !== first.packageName,
  );
  const also = packages.length > 0 ? ` Also in ${packages.join(', ')}: name one as <package>/${query}.` : '';
  return [`${nameInFile(first.symbol)} comes from ${first.packageName}. These are its uses here.${also}`];
}

/** Why there is nothing to say about a name: `fallback` when the project does declare it. */
export function nothingAbout(db: ScipDatabase, query: string, fallback: string): string {
  if (resolveSymbol(db, query).match) return fallback;
  const [library] = librarySymbols(db, query);
  if (library)
    return `'${query}' comes from ${library.packageName}, whose source is not indexed. \`scip-query refs ${query}\` lists its uses here.`;
  return nothingFits(db, query);
}

function choiceNotice(query: string, { match, candidates, total }: SymbolResolution): string[] {
  if (!match) return [];
  const line = Number(/:(\d+)(?:-\d+)?$/.exec(query)?.[1]) - 1;
  if (line >= 0) {
    if (line === match.startLine) return [];
    return [
      `Line ${displayLine(line)} is in ${nameInFile(match.symbol)}, which starts at line ${displayLine(match.startLine)}.`,
    ];
  }
  if (total <= 1) {
    const name = lookupName(match.symbol)?.toLowerCase();
    if (!name || query.toLowerCase().includes(name)) return [];
    return [`Nothing is called '${query}'. This is ${nameInFile(match.symbol)} (${match.relativePath}).`];
  }
  const placed = ({ symbol, relativePath, startLine }: Pick<SymbolMatch, 'symbol' | 'relativePath' | 'startLine'>) =>
    `${nameInFile(symbol)} (${relativePath}:${displayLine(startLine)})`;
  return [
    `${total} definitions are called '${query}'. This is the one used most: ${placed(match)}. ` +
      `Others: ${candidates.slice(0, 3).map(placed).join('; ')}. Put a folder, file or class in front to pick one: <place>/${query}`,
  ];
}
