/** What the package.json files of a project say about its own files. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectFiles } from '../platform/project-listing.js';
import type { ScipDatabase } from '../storage/db.js';
import { within } from './source-paths.js';

export const PACKAGE_FILE = /(?:^|\/)package\.json$/;

export interface PackageFile {
  folder: string;
  name: string | undefined;
  dependencies: ReadonlySet<string>;
  /** Paths and patterns others can import or run. */
  published: readonly string[];
  /** What npm puts into the package, when the package says so. */
  shipped: readonly string[] | undefined;
  /** Nothing in it keeps others from loading any file it ships: it is not private and has no `exports`. */
  open: boolean;
}

export const readPackages = (root: string, files: readonly string[]): PackageFile[] =>
  files.filter((file) => PACKAGE_FILE.test(file)).flatMap((file) => readPackage(root, file));

function readPackage(root: string, file: string): PackageFile[] {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (manifest === null || typeof manifest !== 'object') return [];
  const named = ['dependencies', 'devDependencies', 'peerDependencies'].flatMap((field) =>
    Object.keys(manifest[field] ?? {}),
  );
  const published = ['main', 'module', 'types', 'typings', 'browser', 'react-native', 'exports', 'bin'].flatMap(
    (field) => strings(manifest[field]),
  );
  // This is what Node.js loads when neither says otherwise.
  if (!manifest['main'] && !manifest['exports']) published.push('index.js');
  return [
    {
      folder: folderOf(file),
      name: strings(manifest['name'])[0],
      dependencies: new Set(named),
      published,
      shipped: Array.isArray(manifest['files']) ? strings(manifest['files']) : undefined,
      open: manifest['private'] !== true && !manifest['exports'],
    },
  ];
}

/**
 * Published packages that some of the files ship in and that have no `exports`, so that others can load the files by path.
 * A package without a list of files may never have been meant for npm, so it does not count.
 */
export function openPackages(db: ScipDatabase, files: Iterable<string>): string[] {
  const { projectRoot: root } = db.config;
  const packages = readPackages(root, projectFiles(root)).sort(
    (left, right) => right.folder.length - left.folder.length,
  );
  const found = new Set<string>();
  for (const file of new Set(files)) {
    const home = packages.find(({ folder }) => folder === '' || file.startsWith(`${folder}/`));
    if (!home?.open || !home.shipped || home.name === undefined) continue;
    if (within(home.shipped)(home.folder ? file.slice(home.folder.length + 1) : file)) found.add(home.name);
  }
  return [...found].sort();
}

const strings = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];

export const folderOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));
