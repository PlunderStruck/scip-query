/** What components import, and where that leads. Settings say what an alias stands for, so its path is only compared. */
import { posix } from 'node:path';
import { groupBy } from '../domain/group-by.js';
import { readSourceTextUncached } from '../source/source-text.js';
import type { ScipDatabase } from '../storage/db.js';
import { importsInto } from '../storage/file-imports.js';
import { indexedDocumentPaths } from '../storage/scip-documents.js';
import { createPerDbCache, createPerDbValue } from '../storage/per-db-cache.js';
import { symbolReferences } from './symbol-references.js';

/** `import a, { b as c } from './d'` */
const IMPORT = /\bimport\s+(?:type\s+(?!from\b))?([\w$*{][^'"`;()=<>]*?)\s*\bfrom\s*(["'])([^"'\n]+)\2/g;
/** `* as b`, `c`, `c as d` and `type C` in what follows a default. */
const IMPORTED = /(?:\btype\s+(?!as\b))?([\w$]+|\*)(?:\s+as\s+([\w$]+))?/g;
export const CODE_ENDING = /(?:\.d)?\.[cm]?[jt]sx?$/;
/** The start of `@/a`, `~/a`, `$lib/a`, `#shared/a` and `@composables/a`, which settings lead to some folder. */
const ALIAS = /^(?:[~#$][\w-]*|[@~]{1,2})?\/|^@/;
/** `#imports`, where Nuxt has everything. */
const EVERYTHING = /^#\w+$/;
const PACKAGE_NAME = /^\s*"name"\s*:\s*"([^"]+)"/m;
/** What makes exports known in components that do not import them. */
const AUTO_IMPORTS = /"(?:nuxt(?:-\w+)?|@nuxt\/[\w-]+|unplugin-auto-import)"/;

export interface Import {
  specifier: string;
  start: number;
  end: number;
  /** What it calls each name here: `a` for `default`, `b` for `*` in `* as b`, and `d` for `c` in `{ c as d }`. */
  names: ReadonlyMap<string, string>;
}

/** What a file exports, and the name that others import it by unless it is only the default. */
export interface Exported {
  symbolId: number;
  symbol: string;
  file: string;
  name: string | null;
  isDefault: boolean;
}

const IMPORTS = createPerDbCache<string, readonly Import[]>();
const STEMS = createPerDbValue<ReadonlyMap<string, readonly string[]>>();
const PASSERS = createPerDbCache<number, ReadonlySet<string>>();
const PACKAGES = createPerDbCache<string, string>();

/** Whether an import leads to the file itself, perhaps through another one that passes on what it has, or somewhere else. */
export function whereTo(
  db: ScipDatabase,
  component: string,
  specifier: string,
  wanted: Exported,
): 'there' | 'perhaps' | 'elsewhere' {
  const { file } = wanted;
  if (EVERYTHING.test(specifier)) return 'perhaps';
  if (isOwnPackage(db, file, specifier)) return 'perhaps';
  const found = filesAt(db, component, specifier);
  if (found.includes(file)) return 'there';
  return found.some((one) => passersOf(db, wanted).has(one)) ? 'perhaps' : 'elsewhere';
}

/** The indexed files that an import with a path may mean. An alias says only how the path ends. */
function filesAt(db: ScipDatabase, component: string, specifier: string): readonly string[] {
  const isRelative = specifier.startsWith('.');
  // `$lib/money` is `lib/money` in most projects, and `money` in some folder in others.
  const paths = isRelative
    ? [posix.join(posix.dirname(component), specifier)]
    : [specifier.replace(/^[@~#$]+\/?/, ''), specifier.replace(ALIAS, '')];
  for (const path of paths) {
    const stem = folderless(stemOf(path.replace(/\/$/, '')));
    const found = (stems(db).get(lastPart(stem)) ?? []).filter((file) => {
      const own = folderless(stemOf(file));
      return own === stem || (!isRelative && own.endsWith(`/${stem}`));
    });
    if (found.length > 0) return closest(db, found, component);
  }
  return [];
}

/** Files that export what another one does, by its name or with all that the other has. */
function passersOf(db: ScipDatabase, { symbolId, symbol, file }: Exported): ReadonlySet<string> {
  return PASSERS.get(db, symbolId, () => {
    const named = symbolReferences(db, [{ symbolId, symbol }])
      .get(symbolId)!
      .filter(({ form }) => form === 'export');
    const passers = new Set([file, ...named.map((use) => use.file)]);
    for (let next = [...passers]; next.length > 0; ) {
      const above = importsInto(db, next).filter((one) => one.form === 'reexport-all' && !passers.has(one.file));
      next = [...new Set(above.map((one) => one.file))];
      next.forEach((one) => passers.add(one));
    }
    return passers;
  });
}

export const componentImports = (db: ScipDatabase, component: string, text: string): readonly Import[] =>
  IMPORTS.get(db, component, () => importsIn(text));

function importsIn(text: string): Import[] {
  return [...text.matchAll(IMPORT)].map(({ index, 0: all, 1: clause = '', 3: specifier = '' }) => {
    const [byDefault] = /^[\w$]+/.exec(clause) ?? [];
    const names = new Map(byDefault ? [['default', byDefault]] : []);
    for (const [, name, local = name] of clause.replace(/^[\w$]+/, '').matchAll(IMPORTED)) names.set(name!, local!);
    return { specifier, start: index, end: index + all.length, names };
  });
}

export const hasAutoImports = (db: ScipDatabase, component: string): boolean =>
  foldersAbove(component).some((folder) => AUTO_IMPORTS.test(packageText(db, folder)));

/** `@shop/money` and `@shop/money/round`, for a file of the package `@shop/money`. */
function isOwnPackage(db: ScipDatabase, file: string, specifier: string): boolean {
  const texts = foldersAbove(file).map((folder) => packageText(db, folder));
  const name = PACKAGE_NAME.exec(texts.find((text) => text !== '') ?? '')?.[1];
  return name !== undefined && (specifier === name || specifier.startsWith(`${name}/`));
}

const packageText = (db: ScipDatabase, folder: string): string =>
  PACKAGES.get(db, folder, () => readSourceTextUncached(db, posix.join(folder, 'package.json')));

/** The folders a file is in, the closest first. The root is `.`. */
function foldersAbove(file: string): string[] {
  const folder = posix.dirname(file);
  return folder === '.' ? ['.'] : [folder, ...foldersAbove(folder)];
}

/** Where an alias leads from a component: to its own package if it can, and there to what is least deep. */
function closest(db: ScipDatabase, files: readonly string[], component: string): string[] {
  const folders = foldersAbove(component);
  const own = folders.find((folder) => packageText(db, folder) !== '') ?? '.';
  const inside = files.filter((file) => own === '.' || file.startsWith(`${own}/`));
  const near = inside.length > 0 ? inside : files;
  const least = Math.min(...near.map((file) => file.split('/').length));
  return near.filter((file) => file.split('/').length === least);
}

/** Indexed files by the last part of what others import them by. */
const stems = (db: ScipDatabase): ReadonlyMap<string, readonly string[]> =>
  STEMS.get(db, () => groupBy(indexedDocumentPaths(db), importedAs));

/** `money`, by which others import `lib/money.ts` and `lib/money/index.ts`. */
export const importedAs = (file: string): string => lastPart(folderless(stemOf(file)));

const stemOf = (file: string): string => file.replace(CODE_ENDING, '');
/** `lib/money` for `lib/money/index`. */
const folderless = (stem: string): string => stem.replace(/\/index$/, '');
const lastPart = (stem: string): string => stem.slice(stem.lastIndexOf('/') + 1);
