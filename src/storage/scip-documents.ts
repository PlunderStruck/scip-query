import { posix } from 'node:path';
import type { ScipDatabase } from './db.js';
import { createPerDbCache } from './per-db-cache.js';

const DOCUMENT_PATHS = createPerDbCache<'all', readonly string[]>();

/** Every indexed file, sorted. */
export function indexedDocumentPaths(db: ScipDatabase): readonly string[] {
  return DOCUMENT_PATHS.get(db, 'all', () =>
    db
      .all<{ path: string }>('SELECT relative_path AS path FROM documents ORDER BY relative_path')
      .map(({ path }) => path),
  );
}

/**
 * What a command is limited to: files at one of the paths or below it, or every
 * file when there are none. A path can leave out the folders above it when it
 * means nothing else. `others` are files that count too although the index does
 * not have them.
 */
export function pathScope(
  db: ScipDatabase,
  texts: readonly string[] = [],
  others: readonly string[] = [],
): (file: string) => boolean {
  if (texts.length === 0) return () => true;
  const all = [...indexedDocumentPaths(db), ...others];
  const places = texts.map((text) => {
    const paths = projectPaths(db, text);
    const covers = [...paths.map(isBelow), ...paths.map(isInside)].find((one) => all.some(one));
    if (!covers) throw new Error(`No indexed file is at '${text}' or below it.`);
    return covers;
  });
  return (file) => places.some((covers) => covers(file));
}

const isInside =
  (path: string) =>
  (file: string): boolean =>
    `/${file}/`.includes(`/${path}/`);

const isBelow =
  (path: string) =>
  (file: string): boolean =>
    path === '' || file === path || file.startsWith(`${path}/`);

/** Indexed files at a path, below it, or whose path ends with it. More than one when it says too little. */
export function filesAt(db: ScipDatabase, text: string): readonly string[] {
  const all = indexedDocumentPaths(db);
  const asked = projectPaths(db, text);
  for (const path of asked) {
    if (db.get('SELECT 1 FROM documents WHERE relative_path = ?', path)) return [path];
    const below = all.filter(isBelow(path));
    if (below.length > 0) return below;
  }
  const path = asked.at(-1)!;
  const ending = all.filter((file) => file.endsWith(`/${path}`));
  if (ending.length > 0 || !path.includes('/')) return ending;
  return all.filter((file) => file.includes(`/${path}/`));
}

/** Indexed files with this name, whatever their extension, or else those in folders with this name. */
export function filesCalled(db: ScipDatabase, name: string): readonly string[] {
  const wanted = name.trim().toLowerCase();
  const paths = indexedDocumentPaths(db);
  const called = paths.filter((file) => {
    const base = file.slice(file.lastIndexOf('/') + 1).toLowerCase();
    return base.startsWith(`${wanted}.`);
  });
  return called.length > 0 ? called : paths.filter((file) => file.toLowerCase().includes(`/${wanted}/`));
}

/** The one indexed file a path stands for, or null when there is none. */
export function fileAt(db: ScipDatabase, text: string): string | null {
  const files = filesAt(db, text);
  if (files.length > 1)
    throw new Error(
      `'${text}' names ${files.length} files: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}. Give more of the path.`,
    );
  return files[0] ?? null;
}

/** What a path can be as the index writes it: from the folder that somebody works in, and from the root of the project. */
export function projectPaths({ config }: ScipDatabase, text: string): string[] {
  const path = text.trim().replaceAll('\\', '/');
  const root = `${config.projectRoot.replaceAll('\\', '/')}/`;
  if (`${path}/`.startsWith(root)) return [inProject(path.slice(root.length))];
  const folder = (config.folder ?? '').replaceAll('\\', '/');
  const inFolder = inProject(posix.join(folder, path));
  return folder === '' || folder.startsWith('..') || inFolder.startsWith('..')
    ? [inProject(path)]
    : [inFolder, inProject(path)];
}

const inProject = (path: string): string => posix.normalize(path || '.').replace(/^\.$|\/+$/g, '');
