/** Finds the symbol somebody means by a name, a path and name, a `file:line`, or the index's own name for it. */
import type { ScipDatabase } from '../storage/db.js';
import type { ScipDescriptor, SymbolMatch, SymbolResolution } from '../domain/types.js';
import { classifyFile } from '../domain/file-kind.js';
import { isComponent } from '../domain/project-input.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { fileAt } from '../storage/scip-documents.js';
import { fileOccurrences } from '../storage/scip-occurrences.js';
import { contains, declarationAtLines } from './declaration-owner.js';
import { isKey, lookupName, nameInFile, parseSymbol, plainName, UNNAMED } from './symbol-parser.js';
import { callsWithTextLike } from './route-lookup.js';
import { isNoSymbol, keyedName } from './text-lookup.js';

const NOTHING: SymbolResolution = { match: null, candidates: [], total: 0 };
const RESOLUTIONS = createPerDbCache<string, SymbolResolution>();

const PLACE = /^(.+):(\d+)(?:-(\d+))?$/;

/** Other definitions listed next to the one chosen. */
const ALTERNATIVES = 5;

export function resolveSymbol(db: ScipDatabase, pattern: string): SymbolResolution {
  return RESOLUTIONS.get(db, pattern, () => {
    const exact = declarationsOfNames(db, [pattern.trim()]);
    const placed = exact.length > 0 ? exact : declaredAtLine(db, pattern);
    if (placed.length > 0) return resolutionOf(placed);
    if (isNoSymbol(pattern)) return NOTHING;
    const called = calledSo(db, pattern);
    const equals = called.length > 0 ? called : calledWithin(db, pattern);
    // What tests declare is mostly stand-ins, so `useState` means the library's.
    if (equals[0] && isTest(equals[0]) && usedLibrarySymbols(db, pattern).length > 0) return NOTHING;
    const first = equals
      .slice(0, ALTERNATIVES + 1)
      .flatMap(({ id, file }) => declarationsOf(db, [id]).find(({ relativePath }) => relativePath === file) ?? []);
    return resolutionOf(first, equals.length);
  });
}

/** The symbols a name fits best. `new Pool(…)` is the constructor of `Pool`, or `Pool` when it has none. */
function calledSo(db: ScipDatabase, pattern: string): ReturnType<typeof bestNamed> {
  const [, made] = /^new ([\w$.]+)\(.*\)$/.exec(pattern.trim()) ?? [];
  const constructed = made ? bestNamed(db, `${made}.constructor`) : [];
  return constructed.length > 0 ? constructed : bestNamed(db, made ?? pattern);
}

/** Members of objects without a name by what is around those: `api.load` in `const api = { load() { … } }`. */
function calledWithin(db: ScipDatabase, text: string): NamedSymbol[] {
  const { name, around } = parsePattern(text);
  let owner: SymbolMatch | null = null;
  // The key of an object covers no more than its name.
  for (; around.length > 0 && (!owner || isKey(owner.symbol)); around.pop()) {
    owner = resolveSymbol(db, around.join('/')).match;
    if (!owner) return [];
  }
  if (!owner) return [];
  const { relativePath: file, startLine, startChar = 0, endLine, endChar = 0 } = owner;
  const range = { startLine, startChar, endLine, endChar };
  const symbols = (fileOccurrences(db, file) ?? [])
    .filter((one) => one.definition && contains(range, one.startLine, one.startChar) && lookupName(one.symbol) === name)
    .map(({ symbol }) => symbol);
  return declarationsOfNames(db, symbols)
    .filter(({ relativePath }) => relativePath === file)
    .map(({ symbolId, symbol }) => ({ id: symbolId, symbol, file }));
}

export const findFirstSymbolMatch = (db: ScipDatabase, pattern: string): SymbolMatch | null =>
  resolveSymbol(db, pattern).match;

/** The first declaration of each of these symbols. Those of packages have none. */
export const declarationsNamed = (db: ScipDatabase, symbols: readonly string[]): Map<string, SymbolMatch> =>
  new Map(
    declarationsOfNames(db, symbols)
      .reverse()
      .map((match) => [match.symbol, match]),
  );

/** The first declaration of each symbol. */
export const symbolsById = (db: ScipDatabase, ids: readonly number[]): Map<number, SymbolMatch> =>
  new Map(
    declarationsOf(db, ids)
      .reverse()
      .map((match) => [match.symbolId, match]),
  );

function resolutionOf(matches: readonly SymbolMatch[], total = matches.length): SymbolResolution {
  const [match = null, ...others] = matches;
  return {
    match,
    candidates: others.slice(0, ALTERNATIVES).map(({ symbol, relativePath, startLine }) => ({
      symbol,
      shortName: nameInFile(symbol),
      relativePath,
      startLine,
    })),
    total,
  };
}

const declarationsOfNames = (db: ScipDatabase, symbols: readonly string[]): SymbolMatch[] =>
  declarationsOf(db, [...db.symbolIds(symbols).values()]);

/** Where symbols are declared, in file and line order. A parameter or key covers nothing but its name. */
function declarationsOf(db: ScipDatabase, ids: readonly number[]): SymbolMatch[] {
  const asked = `gs.id IN (SELECT value FROM json_each(?))`;
  const covered = db.all<SymbolMatch>(
    `SELECT gs.id AS symbolId, gs.symbol, der.document_id AS documentId, d.relative_path AS relativePath,
            der.start_line AS startLine, der.start_char AS startChar, der.end_line AS endLine, der.end_char AS endChar
       FROM global_symbols gs
       JOIN defn_enclosing_ranges der ON der.symbol_id = gs.id
       JOIN documents d ON d.id = der.document_id
      WHERE ${asked} ORDER BY d.relative_path, der.start_line`,
    JSON.stringify(ids),
  );
  const found = new Set(covered.map(({ symbolId }) => symbolId));
  const rest = ids.filter((id) => !found.has(id));
  if (rest.length === 0) return covered;
  const named = db
    .all<Pick<SymbolMatch, 'symbolId' | 'symbol' | 'documentId' | 'relativePath'>>(
      `SELECT DISTINCT gs.id AS symbolId, gs.symbol, d.id AS documentId, d.relative_path AS relativePath
         FROM global_symbols gs
         JOIN mentions m ON m.symbol_id = gs.id AND m.role = 1
         JOIN chunks c ON c.id = m.chunk_id
         JOIN documents d ON d.id = c.document_id
        WHERE ${asked} ORDER BY d.relative_path`,
      JSON.stringify(rest),
    )
    .flatMap((declared) => {
      const name = fileOccurrences(db, declared.relativePath)?.find(
        ({ definition, symbol }) => definition && symbol === declared.symbol,
      );
      if (!name) return [];
      const { startLine, startChar, endLine, endChar } = name;
      return [{ ...declared, startLine, startChar, endLine, endChar }];
    });
  return [...covered, ...named];
}

// By name

interface NamedSymbol {
  id: number;
  symbol: string;
  file: string;
}

/** What was asked for: `Store.load`, `src/store.ts:load()` and `store/Store#load` all name `load` and what is around it. */
interface NamePattern {
  name: string;
  /** Folders, file and owners, outermost first. Any may be left out. */
  around: string[];
  callable: boolean;
}

function parsePattern(pattern: string): NamePattern {
  const trimmed = pattern.trim();
  // `[Symbol.iterator]` is one name.
  const written = trimmed.replace(/\([^()]*\)\.?$/, '').match(/(?:\[[^\]]*\]|[^\s/\\.:#`])+/g) ?? [];
  const parts = written
    .filter((part) => part !== '{…}')
    // As in `Store.<get>size` and `Store.<constructor>()`.
    .map((part) => part.replace(/^<[gs]et>/, '').replace(/^<(constructor)>$/, '$1'));
  return { name: parts.at(-1) ?? '', around: parts.slice(0, -1), callable: /\(\)\.?$/.test(trimmed) };
}

/** Definitions that fit a pattern equally well and better than all others, the most used first. */
function bestNamed(db: ScipDatabase, text: string): NamedSymbol[] {
  const pattern = parsePattern(text);
  let named = symbolsNamed(db, pattern.name);
  if (named.length === 0) {
    const longer = namesContaining(db, pattern.name);
    if (new Set(longer.map((name) => name.toLowerCase())).size === 1) named = symbolsNamed(db, longer[0]!);
  }
  const fitting = named.flatMap((symbol) => {
    const fit = fitOf(symbol, pattern);
    return fit ? { symbol, fit } : [];
  });
  if (fitting.length === 0) return [];
  fitting.sort((left, right) => compareFits(left.fit, right.fit));
  const best = fitting.filter(({ fit }) => compareFits(fit, fitting[0]!.fit) === 0).map(({ symbol }) => symbol);
  if (best.length === 1) return best;
  const usesOf = ({ id }: NamedSymbol): number =>
    db.get<{ uses: number }>('SELECT COUNT(*) AS uses FROM mentions WHERE symbol_id = ? AND role != 1', id)!.uses;
  return best
    .map((symbol) => ({ symbol, nested: ownersOf(symbol).length, uses: usesOf(symbol) }))
    .sort(
      (left, right) =>
        left.nested - right.nested ||
        right.uses - left.uses ||
        left.symbol.file.localeCompare(right.symbol.file) ||
        left.symbol.symbol.localeCompare(right.symbol.symbol),
    )
    .map(({ symbol }) => symbol);
}

function symbolsNamed(db: ScipDatabase, name: string): NamedSymbol[] {
  return db.all<NamedSymbol>(
    `SELECT DISTINCT gs.id, gs.symbol, d.relative_path AS file
         FROM global_symbols gs
         JOIN mentions m ON m.symbol_id = gs.id AND m.role = 1
         JOIN chunks c ON c.id = m.chunk_id
         JOIN documents d ON d.id = c.document_id
        WHERE gs.display_name = ? COLLATE NOCASE`,
    name,
  );
}

/** A symbol of an installed package. The index knows its name and uses, not its source. */
interface LibrarySymbol {
  symbol: string;
  symbolId: number;
  packageName: string;
}

/** Symbols of installed packages that a pattern means when it means nothing in the project, the most used first. */
export const librarySymbols = (db: ScipDatabase, text: string): LibrarySymbol[] =>
  resolveSymbol(db, text).match ? [] : usedLibrarySymbols(db, text);

function usedLibrarySymbols(db: ScipDatabase, text: string): LibrarySymbol[] {
  const pattern = parsePattern(text);
  if (pattern.name === '' || isNoSymbol(text)) return [];
  return db
    .all<{ id: number; symbol: string; uses: number }>(
      `SELECT gs.id, gs.symbol, (SELECT COUNT(*) FROM mentions m WHERE m.symbol_id = gs.id) AS uses
         FROM global_symbols gs
        WHERE gs.display_name = ? COLLATE NOCASE
          AND NOT EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = gs.id AND m.role = 1)
        ORDER BY gs.display_name = ? DESC, uses DESC`,
      pattern.name,
      pattern.name,
    )
    .filter(({ symbol }) => distanceTo(pattern.around, placeOf({ symbol, file: packageOf(symbol) })) !== null)
    .map(({ id, symbol }) => ({ symbol, symbolId: id, packageName: packageOf(symbol) }));
}

/** The package people install, whose types may come from `@types`. */
export function packageOf(symbol: string): string {
  const parsed = parseSymbol(symbol);
  const name = 'packageName' in parsed ? parsed.packageName : '';
  return name.replace(/^@types\/(?:([^_]+)__)?/, (_, scope?: string) => (scope ? `@${scope}/` : ''));
}

function namesContaining(db: ScipDatabase, part: string): string[] {
  if (part === '') return [];
  return db
    .all<{
      name: string;
    }>(
      `SELECT DISTINCT display_name AS name FROM global_symbols WHERE display_name LIKE ? ESCAPE '\\'`,
      `%${part.replace(/[%_\\]/g, '\\$&')}%`,
    )
    .map(({ name }) => name);
}

/** What makes one symbol fit a pattern better than another, in order of weight. Less is better. */
type Fit = [letterCase: number, callable: number, distance: number, role: number, kind: number];

function compareFits(left: Fit, right: Fit): number {
  const at = left.findIndex((part, index) => part !== right[index]);
  return at === -1 ? 0 : left[at]! - right[at]!;
}

function fitOf(symbol: NamedSymbol, { name, around, callable }: NamePattern): Fit | null {
  const distance = distanceTo(around, placeOf(symbol));
  if (distance === null) return null;
  const descriptor = descriptorsOf(symbol.symbol).at(-1)!;
  return [
    Number(plainName(descriptor) !== name),
    Number(callable && descriptor.suffix !== 'method'),
    distance,
    Number(isTest(symbol)),
    Number(!isDeclaration(symbol)),
  ];
}

const isTest = ({ file }: NamedSymbol): boolean => classifyFile(file) === 'test';

/** How many parts of the place lie between those asked for. Null when it is another place. */
function distanceTo(around: readonly string[], place: readonly string[]): number | null {
  let distance = 0;
  const lower = place.map((part) => part.toLowerCase());
  let end = lower.length;
  for (const part of [...around].reverse()) {
    const at = lower.slice(0, end).lastIndexOf(part.toLowerCase());
    if (at === -1) return null;
    distance += end - 1 - at;
    end = at;
  }
  return distance;
}

/** Folders, file and owners of a symbol, taken apart like a pattern. */
function placeOf({ symbol, file }: Omit<NamedSymbol, 'id'>): string[] {
  const path = file.split(/[/.]/);
  const modules = descriptorsOf(symbol)
    .slice(0, -1)
    .filter(({ suffix }) => suffix === 'namespace')
    .flatMap(({ name }) => name.split(/[/.]/))
    .filter((name) => !path.includes(name));
  return [...path, ...modules, ...ownersOf({ symbol }).map(plainName)];
}

const ownersOf = ({ symbol }: Pick<NamedSymbol, 'symbol'>): ScipDescriptor[] =>
  descriptorsOf(symbol)
    .slice(0, -1)
    .filter(({ name, suffix }) => suffix !== 'namespace' && !UNNAMED.test(name));

function descriptorsOf(symbol: string): ScipDescriptor[] {
  const parsed = parseSymbol(symbol);
  return 'descriptors' in parsed ? parsed.descriptors : [];
}

/** A function, type or constant of a file, or a method of a type, as opposed to fields, keys and what functions declare. */
function isDeclaration({ symbol }: NamedSymbol): boolean {
  const descriptors = descriptorsOf(symbol);
  const { suffix } = descriptors.at(-1)!;
  const owners = descriptors.slice(0, -1).filter((owner) => owner.suffix !== 'namespace');
  if (owners.length === 0) return suffix !== 'meta';
  return suffix === 'method' && owners.every((owner) => owner.suffix === 'type');
}

/** A path with an extension, and perhaps lines, rather than the name of a symbol. */
const FILE = /^(?=.*[/\\]|.*\.(?:[cm]?[jt]sx?|json)(?::|$))(?:.*[/\\])?([^/\\:]+)\.\w{1,5}(?::[\d-]+)?$/;

/** Says that no symbol fits a pattern, and what may have been meant. */
export function nothingFits(db: ScipDatabase, text: string): string {
  if (fileAt(db, text)) return `'${text}' is a file, and this asks for a symbol in one.`;
  const [, path = text] = PLACE.exec(text) ?? [];
  if (isComponent(path)) return `The code of components like '${path}' is not read, only searched for what it uses.`;
  const what = !FILE.test(text)
    ? `Nothing is called '${text}'.`
    : PLACE.test(text)
      ? `Nothing in the index is at '${text}'.`
      : `The index has no file '${text}'.`;
  const suggestions = nearestNames(db, text);
  return suggestions.length > 0 ? `${what} Did you mean ${suggestions.join(', ')}?` : what;
}

/** Files of the same name elsewhere, unless the file exists and only the line does not. */
function filesLike(db: ScipDatabase, text: string, name: string, limit: number): string[] {
  if (fileAt(db, PLACE.exec(text)?.[1] ?? text)) return [];
  return db
    .all<{ path: string }>(
      `SELECT relative_path AS path FROM documents
        WHERE '/' || relative_path LIKE '%/' || ? || '.%' ESCAPE '\\' ORDER BY length(relative_path), relative_path LIMIT ?`,
      name.replace(/[\\%_]/g, '\\$&'),
      limit,
    )
    .map(({ path }) => path);
}

/** What somebody may have meant by a pattern that fits nothing, most likely first. */
export function nearestNames(db: ScipDatabase, text: string, limit = 5): string[] {
  const [, file] = FILE.exec(text) ?? [];
  if (file !== undefined) return filesLike(db, text, file, limit);
  if (isNoSymbol(text))
    return callsWithTextLike(db, text, limit).map(
      ({ name, key, file: path, startLine }) => `${keyedName(name, key)} (${path}:${startLine + 1})`,
    );
  const { name } = parsePattern(text);
  if (name === '') return [];
  const elsewhere = symbolsNamed(db, name);
  if (elsewhere.length > 0)
    return elsewhere.slice(0, limit).map(({ symbol, file }) => `${nameInFile(symbol)} (${file})`);
  const containing = namesContaining(db, name).sort(
    (left, right) => left.length - right.length || left.localeCompare(right),
  );
  if (containing.length >= limit) return containing.slice(0, limit);
  const wanted = name.toLowerCase();
  const most = Math.max(1, Math.floor(name.length / 3));
  const close = db
    .all<{ other: string }>(
      `SELECT DISTINCT display_name AS other FROM global_symbols
        WHERE display_name IS NOT NULL AND length(display_name) BETWEEN ? AND ?`,
      name.length - most,
      name.length + most,
    )
    .map(({ other }) => ({ other, edits: editsBetween(other.toLowerCase(), wanted, most) }))
    .filter(({ other, edits }) => edits <= most && !containing.includes(other))
    .sort((left, right) => left.edits - right.edits || left.other.localeCompare(right.other));
  return [...containing, ...close.map(({ other }) => other)].slice(0, limit);
}

/** Letters to add, drop or change; counting stops above `most`. */
function editsBetween(left: string, right: string, most: number): number {
  let previous = Array.from({ length: right.length + 1 }, (_, at) => at);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    for (let at = 1; at <= right.length; at++)
      current[at] = Math.min(
        current[at - 1]! + 1,
        previous[at]! + 1,
        previous[at - 1]! + Number(left[row - 1] !== right[at - 1]),
      );
    if (Math.min(...current) > most) return most + 1;
    previous = current;
  }
  return previous[right.length]!;
}

// By place

/** What is declared at `file:line` or around `file:line-line`. */
function declaredAtLine(db: ScipDatabase, pattern: string): SymbolMatch[] {
  const [, path, from, to] = PLACE.exec(pattern.trim()) ?? [];
  const file = path && fileAt(db, path);
  if (!file) return [];
  const startLine = Math.max(0, Number(from) - 1);
  const endLine = to ? Math.max(startLine, Number(to) - 1) : startLine;
  const { id } = db.get<{ id: number }>('SELECT id FROM documents WHERE relative_path = ?', file)!;
  const declared = declarationAtLines(db, id, file, startLine, endLine);
  return declared ? [declared] : [];
}
