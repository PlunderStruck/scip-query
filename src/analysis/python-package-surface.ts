import { posix } from 'node:path';
import { projectFileExists, readProjectFileText } from '../source/primitives/project-file-boundary.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache } from '../storage/per-db-cache.js';

/** Whether code outside the project may use the name: it has no underscore and belongs to a package others install. */
export function isPublicPythonName(db: ScipDatabase, file: string, symbol: string): boolean {
  const path = symbol.slice(symbol.indexOf('/') + 1).split(/[#/.()]+/);
  const isPrivate = [...file.replace(/\.pyi?$/, '').split('/'), ...path].some((part) => /^_(?!_)/.test(part));
  return !isPrivate && isPublished(db, posix.dirname(file));
}

/** Whether the nearest project description around a folder says how to build a package from it. */
function isPublished(db: ScipDatabase, folder: string): boolean {
  return PUBLISHED.get(db, folder, () => {
    const root = db.config.projectRoot;
    const at = (name: string): string => posix.join(folder, name);
    if (projectFileExists(root, at('setup.py')) || projectFileExists(root, at('setup.cfg'))) return true;
    if (projectFileExists(root, at('pyproject.toml')))
      return /^\[build-system\]/m.test(
        readProjectFileText(root, at('pyproject.toml'), { inputKind: 'Python manifest' }),
      );
    return folder !== '.' && isPublished(db, posix.dirname(folder));
  });
}

const PUBLISHED = createPerDbCache<string, boolean>();
