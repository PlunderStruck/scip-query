import { posix } from 'node:path';
import { ignoredPaths } from '../../platform/git-ignored.js';
import type { FileImport } from '../../storage/file-imports.js';

const CODE_ENDING = /(?:\.d)?\.[cm]?[jt]sx?$/;
/** A name that no pattern was written for. */
const ANY = 'scip-query-asks';

/** What SvelteKit and React Router make for each route, in a folder that only a setting they also make leads to. */
const MADE_FOR_ROUTE = /^\.\/(?:\$types(?:\.js)?$|\+types\/)/;

/**
 * Imports whose file may be missing only because nobody built the project or installed its packages yet, which is what
 * git ignoring it says. A pattern such as `*.js` does not: it is about what files of the project are compiled to.
 */
export function unbuiltImports(root: string, imports: readonly FileImport[]): Set<FileImport> {
  const lost = imports.filter(({ missing }) => missing);
  const paths = new Set(lost.flatMap(({ missing }) => missing!));
  const ignored = ignoredPaths(root, [...paths].flatMap(questions));
  return new Set(
    lost.filter(
      ({ missing, specifier }) => MADE_FOR_ROUTE.test(specifier) || missing!.some((path) => isMeant(path, ignored)),
    ),
  );
}

const questions = (path: string): string[] => [path, neighbour(path), sameEnding(path), folderInstead(path)];

const isMeant = (path: string, ignored: ReadonlySet<string>): boolean =>
  ignored.has(neighbour(path)) ||
  (ignored.has(path) && !ignored.has(sameEnding(path))) ||
  (!CODE_ENDING.test(path) && ignored.has(folderInstead(path)));

/** Ignored when the whole folder is. */
const neighbour = (path: string): string => posix.join(posix.dirname(path), `${ANY}.ts`);
const sameEnding = (path: string): string =>
  posix.join(posix.dirname(path), `${ANY}${CODE_ENDING.exec(path)?.[0] ?? posix.extname(path)}`);
const folderInstead = (path: string): string => posix.join(path, `${ANY}.ts`);
