import type { ScipDatabase } from './db.js';
import { createPerDbCache } from './per-db-cache.js';

const DOCUMENT_PATHS = createPerDbCache<'all', readonly string[]>();

/** Every indexed file, sorted, or those whose path contains `scope`. */
export function indexedDocumentPaths(db: ScipDatabase, { scope }: { scope?: string } = {}): readonly string[] {
  const paths = DOCUMENT_PATHS.get(db, 'all', () =>
    db
      .all<{ path: string }>('SELECT relative_path AS path FROM documents ORDER BY relative_path')
      .map(({ path }) => path),
  );
  return scope ? paths.filter((path) => path.includes(scope)) : paths;
}

/** Indexed files at a path, below it, or whose path ends with it. More than one when it says too little. */
export function filesAt(db: ScipDatabase, text: string): readonly string[] {
  const path = projectPath(db, text);
  const paths = indexedDocumentPaths(db);
  if (path === '') return paths;
  if (db.get('SELECT 1 FROM documents WHERE relative_path = ?', path)) return [path];
  const below = paths.filter((file) => file.startsWith(`${path}/`));
  if (below.length > 0) return below;
  const ending = paths.filter((file) => file.endsWith(`/${path}`));
  if (ending.length > 0 || !path.includes('/')) return ending;
  return paths.filter((file) => file.includes(`/${path}/`));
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

/** A path as the index writes it. */
function projectPath({ config }: ScipDatabase, text: string): string {
  const path = text.trim().replaceAll('\\', '/');
  const root = `${config.projectRoot.replaceAll('\\', '/')}/`;
  return (path.startsWith(root) ? path.slice(root.length) : path).replace(/^(?:\.\/)+|^\.$|\/+$/g, '');
}
