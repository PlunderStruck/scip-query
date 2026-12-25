/** Routes that a framework takes from where a file is, as from `app/api/members/[id]/route.ts`. */
import { classifyFile } from '../domain/file-kind.js';
import { groupBy } from '../domain/group-by.js';
import { readSourceTextUncached } from '../source/source-text.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache, createPerDbValue } from '../storage/per-db-cache.js';
import { placesOf, type Place } from './places.js';
import { CONVENTIONS, type Answers, type Convention } from './route-conventions.js';
import { fits, isNamed, isOpen, isPlain, isPutIn, names, partsOfPath, RouteTree, wordsOf } from './route-path.js';

export interface FileRoute {
  file: string;
  documentId: number;
  /** As the names of the folders have it, such as `/api/members/[id]`. */
  path: string;
  /** Of the path, in small letters. */
  parts: readonly string[];
  answers: Answers;
  /** It shows something to people, who come by a link. */
  isPage: boolean;
  /** The folder of its program. */
  root: string;
}

/** Code of a file that answers requests, of a method or of any. */
export interface FileAnswer {
  /** As the framework wants it exported. */
  name: string;
  method: string | undefined;
  place: Place;
}

interface FileRoutes {
  /** By the folders of the programs in the project. */
  trees: ReadonlyMap<string, RouteTree<FileRoute>>;
  byFile: ReadonlyMap<string, FileRoute>;
  /** By their last part, or `OPEN_END`. */
  byEnd: ReadonlyMap<string, readonly FileRoute[]>;
}
/** Of what ends in something that can be anything. */
const OPEN_END = '*';

const ROUTES = createPerDbValue<FileRoutes>();
const AT = createPerDbCache<string, readonly Convention[]>();
const LANGUAGE = /^\/\[(?:locale|lang|lng|language)\]/;

/**
 * Files that answer a path. `/pricing` leads to `app/[locale]/pricing/page.tsx` as well. Of several programs in a project,
 * the one around `near` goes first.
 */
export function fileRoutesFor(db: ScipDatabase, path: string, near = ''): readonly FileRoute[] {
  const { trees } = routesOf(db);
  const parts = partsOfPath(path);
  const found = [...trees.values()].flatMap((tree) => {
    const routes = tree.find(parts);
    if (routes.length > 0 || parts.length === 0) return routes;
    return tree.find(['[locale]', ...parts]).filter((route) => LANGUAGE.test(route.path));
  });
  const own = found.filter(({ root }) => near.startsWith(root));
  const all = near !== '' && own.length > 0 ? own : found;
  // A page for everything says nothing next to one for this.
  const named = all.map(({ parts: own }) => own.filter(isNamed).length);
  return all.filter((_, at) => named[at] === Math.max(...named));
}

/**
 * Files whose paths end like one of which nobody knows the beginning: that of `${memberPath(id)}/orders`, whose words are
 * `before`, or of `/pay` in the pages of `src/app/shop`, which a server of their own may have at its root. The last thing
 * before the end has to be named there. Those with the most in common with the file that asks go first.
 */
export function fileRoutesEnding(
  db: ScipDatabase,
  path: string,
  { before, near }: { before: readonly string[]; near: string },
): readonly FileRoute[] {
  const end = partsOfPath(path);
  const last = end.at(-1)!;
  const { byEnd } = routesOf(db);
  const all = isPutIn(last) ? allFileRoutes(db) : [...(byEnd.get(last) ?? []), ...(byEnd.get(OPEN_END) ?? [])];
  const around = wordsOf(near.replace(/[^/]*$/, ''));
  let most = 0;
  let best: FileRoute[] = [];
  for (const route of all) {
    const says = saysOfEnd(route, end, before, around);
    if (says > most) best = [];
    if (says >= most) best.push(route);
    most = Math.max(most, says);
  }
  return best;
}

/** How much the path of a route has in common with one that ends in `end`, or -1 when it is another one. */
function saysOfEnd(
  { parts }: FileRoute,
  end: readonly string[],
  before: readonly string[],
  around: readonly string[],
): number {
  const start = parts.length - end.length;
  if (start < 1 || !end.every((asked, at) => fits(parts[start + at]!, asked))) return -1;
  const fixed = parts.slice(0, start).filter((part) => !isOpen(part));
  const isMeant =
    before.length > 0 ? fixed.length > 0 && names(before, fixed.at(-1)!) : fixed.every((part) => names(around, part));
  if (!isMeant) return -1;
  const same = end.filter((asked) => parts.includes(asked, start)).length;
  const count = (words: readonly string[]): number => fixed.filter((part) => names(words, part)).length;
  return same * 10_000 + count(before) * 100 + count(around);
}

/** The parts of all paths that lead to a route. */
export const pathsOf = ({ path }: FileRoute): string[][] => variantsOf(path.split('/').filter(Boolean));

export const fileRouteOf = (db: ScipDatabase, file: string): FileRoute | undefined => routesOf(db).byFile.get(file);

export const allFileRoutes = (db: ScipDatabase): Iterable<FileRoute> => routesOf(db).byFile.values();

/** What of a file answers. The file itself when it passes on what another one exports, and nothing when it is no route. */
export function answersOf(db: ScipDatabase, { documentId, file, answers }: FileRoute): FileAnswer[] {
  const places = placesOf(db, documentId, file);
  const exported = db.all<{ symbolId: number; name: string; isDefault: 0 | 1 }>(
    `SELECT r.symbol_id AS symbolId, g.display_name AS name, r.exported = 2 AS isDefault
       FROM defn_enclosing_ranges r JOIN global_symbols g ON g.id = r.symbol_id
      WHERE r.document_id = ? AND r.exported > 0 ORDER BY r.id`,
    documentId,
  );
  const placeOf = (isMeant: (one: (typeof exported)[number]) => boolean): Place[] =>
    exported.filter(isMeant).flatMap(({ symbolId }) => places.of(symbolId) ?? []);
  const found = answers.flatMap(([wanted, method]) =>
    placeOf(({ name, isDefault }) => (wanted === 'default' ? isDefault === 1 : name === wanted)).map((place) => ({
      name: wanted,
      method,
      place,
    })),
  );
  if (found.length > 0) return found;
  const text = readSourceTextUncached(db, file);
  // `export { handle as GET, handle as POST }`
  const renamed = answers.flatMap(([wanted, method]) => {
    const [, local] = new RegExp(String.raw`\bexport\s*\{[^}]*?([\w$]+)\s+as\s+${wanted}\b`).exec(text) ?? [];
    return placeOf(({ name }) => name === local).map((place) => ({ name: wanted, method, place }));
  });
  if (renamed.length > 0) return renamed;
  return PASSES_ON.test(text) ? [{ name: '*', method: undefined, place: places.file }] : [];
}
const PASSES_ON = /\bexport\s*(?:default\b|[{*])|\bmodule\.exports\b/;

const routesOf = (db: ScipDatabase): FileRoutes =>
  ROUTES.get(db, () => {
    const trees = new Map<string, RouteTree<FileRoute>>();
    const byFile = new Map<string, FileRoute>();
    for (const { id, file } of db.all<{ id: number; file: string }>(
      'SELECT id, relative_path AS file FROM documents',
    )) {
      const found = routeOf(db, file);
      if (!found || classifyFile(file) === 'test') continue;
      const { parts: own, ...rest } = found;
      const path = `/${own.join('/')}`;
      const route = { file, documentId: id, path, parts: partsOfPath(path), ...rest };
      byFile.set(file, route);
      const tree = trees.get(route.root) ?? new RouteTree<FileRoute>();
      trees.set(route.root, tree);
      for (const parts of variantsOf(own)) tree.add(parts, route);
    }
    const endOf = ({ parts }: FileRoute): string => (isPlain(parts.at(-1) ?? '') ? parts.at(-1)! : OPEN_END);
    return { trees, byFile, byEnd: groupBy(byFile.values(), endOf) };
  });

/** Where the folders of a convention may begin. */
const FOLDER = /(?<=^|\/)(?=(?:app|src|pages|server)\/)/g;

type Declared = Pick<FileRoute, 'answers' | 'isPage'> & { parts: string[] };

function routeOf(db: ScipDatabase, file: string): (Declared & { root: string }) | null {
  for (const { index } of file.matchAll(FOLDER)) {
    const root = file.slice(0, index);
    for (const convention of conventionsAt(db, root)) {
      const route = routeBelow(convention, file.slice(index));
      if (route) return { ...route, root };
    }
  }
  return null;
}

function routeBelow({ folders, file, parts: partsOf, answers, isPage }: Convention, path: string): Declared | null {
  const folder = folders.find((one) => path.startsWith(`${one}/`));
  const [, own, method] = (folder && file.exec(path.slice(folder.length + 1))) || [];
  const parts = own === undefined ? null : partsOf(own);
  if (!parts) return null;
  return {
    parts,
    isPage: isPage === true,
    answers: method ? answers.map(([name]) => [name, method] as const) : answers,
  };
}

/** The conventions that hold in a folder, by the package.json or the settings that stand in it. */
const conventionsAt = (db: ScipDatabase, folder: string): readonly Convention[] =>
  AT.get(db, folder, () => {
    const manifest = readSourceTextUncached(db, `${folder}package.json`);
    const has = (config: string): boolean =>
      db.get(
        'SELECT 1 FROM documents WHERE relative_path IN (SELECT value FROM json_each(?))',
        JSON.stringify(['.js', '.mjs', '.ts'].map((ending) => folder + config + ending)),
      ) !== undefined;
    return CONVENTIONS.filter(({ packages, config }) => packages.test(manifest) || (config && has(config)));
  });

/** `/[lang]?/about` answers `/en/about` and `/about`. */
const variantsOf = (parts: readonly string[]): string[][] =>
  parts
    .map((part) => part.toLowerCase())
    .reduce<
      string[][]
    >((all, part) => [...(part.endsWith('?') ? all : []), ...all.map((one) => [...one, part.replace(/\?$/, '')])], [[]]);
