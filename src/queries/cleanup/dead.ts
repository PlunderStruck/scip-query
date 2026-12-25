import { openPackages } from '../../analysis/package-files.js';
import type { Mention } from '../../analysis/file-mentions.js';
import type { ScipDatabase } from '../../storage/db.js';
import { unknownLoads } from '../../storage/file-imports.js';
import { pathScope } from '../../storage/scip-documents.js';
import { removable, type Removable } from './removable.js';
import { ProjectUse, type UnusedDeclaration, type UnusedFile } from './unused.js';

export interface MentionedFile {
  file: string;
  loc: number;
  /** Zero-based. */
  mention: Mention;
}

/** What nobody in the project needs, largest first, and who else may. */
export interface DeadCode extends Removable {
  /** Files nothing imports or loads as far as the code shows, but that a comment, a setting or a string names. */
  mentionedFiles: MentionedFile[];
  /** Files only tests import. */
  testOnlyFiles: UnusedFile[];
  /** Declarations only tests need. */
  testOnlyDeclarations: UnusedDeclaration[];
  /** Declarations that are exported although only their own file needs them. */
  needlessExports: UnusedDeclaration[];
  /** Published packages that some of it ships in and that have no `exports`, so that others can load it by path. */
  openPackages: string[];
  /** Where code loads files by a path that only running it tells. They may be among these. Zero-based. */
  unknownLoads: Array<{ file: string; line: number }>;
}

/**
 * Code nothing in use needs, with what only that code needed. Rust, Python and others only appear under
 * `declarations`. `paths` limit where it starts. With `published`, users of published packages do not count.
 */
export function dead(
  db: ScipDatabase,
  { paths, published: ownUsesOnly = false }: { paths?: readonly string[]; published?: boolean } = {},
): DeadCode {
  const inScope = pathScope(db, paths);
  const project = new ProjectUse(db, { published: ownUsesOnly });
  const { files, declarations, unread, published } = removable(db, project, paths);
  const { testOnlyFiles, testOnlyDeclarations, needlessExports } = project.halfUsed();
  const gone = new Set<string | number>([
    ...files.map(({ file }) => file),
    ...declarations.map(({ symbolId }) => symbolId),
  ]);
  const staysThere = (one: UnusedDeclaration): boolean => !gone.has(one.file) && !gone.has(one.symbolId);
  const wanted = <T extends { file: string }>(found: readonly T[]): T[] => found.filter(({ file }) => inScope(file));
  const found = {
    files: largestFirst(files),
    declarations: largestFirst(declarations),
    unread: largestFirst(unread),
    published: largestFirst(published),
    mentionedFiles: largestFirst(
      wanted([...project.mentioned].map(([file, mention]) => ({ file, loc: project.describe(file).loc, mention }))),
    ),
    testOnlyFiles: largestFirst(wanted(testOnlyFiles)),
    testOnlyDeclarations: largestFirst(wanted(testOnlyDeclarations)),
    needlessExports: largestFirst(wanted(needlessExports.filter(staysThere))),
  };
  const isJudged = new Set(project.judged);
  const { published: _, ...going } = found;
  const places = Object.values(going).flatMap((rows) => rows.map(({ file }) => file));
  return {
    ...found,
    openPackages: openPackages(db, places),
    unknownLoads: files.length > 0 ? unknownLoads(db).filter(({ file }) => isJudged.has(file)) : [],
  };
}

const largestFirst = <T extends { file: string; loc: number }>(found: readonly T[]): T[] =>
  [...found].sort((left, right) => right.loc - left.loc || (left.file < right.file ? -1 : 1));
