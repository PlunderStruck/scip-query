import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { isEngineSource, pathPerLine, runEngineOnFiles } from '../../platform/engine.js';
import { splitGitPaths, withoutOutput } from '../../platform/project-listing.js';
import { importOf, type FileImport } from '../../storage/file-imports.js';
import type { FunctionRow } from '../../storage/function-rows.js';
import { readBaseContents } from '../../analysis/base-content.js';

/** Files that differ between a commit and the working tree. */
interface Changes {
  commit: string;
  /** Changed, added and deleted files, sorted. */
  all: string[];
  added: ReadonlySet<string>;
  deleted: ReadonlySet<string>;
}

export function changesSince(projectRoot: string, commit: string): Changes {
  const fields = splitGitPaths(
    git(projectRoot, ['diff', '--relative', '--no-renames', '--name-status', '-z', commit, '--']),
  );
  const added = new Set(splitGitPaths(git(projectRoot, ['ls-files', '-z', '--others', '--exclude-standard'])));
  const deleted = new Set<string>();
  const all = new Set(added);
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const file = fields[at + 1]!;
    all.add(file);
    if (fields[at] === 'A') added.add(file);
    if (fields[at] === 'D' && !added.delete(file)) deleted.add(file);
  }
  return { commit, all: [...all].sort(), added, deleted };
}

/** Functions and imports as they were at a commit. */
interface BaseFacts {
  /** Every TypeScript and JavaScript file there was. */
  files: string[];
  /** Functions of the files that changed since. */
  functions: FunctionRow[];
  /** Every import. */
  imports: FileImport[];
}

/** Settings that decide where an import leads. */
const RESOLUTION_SETTINGS = /(?:^|\/)(?:[jt]sconfig[^/]*|package)\.json$/;

/**
 * Only files that changed, and those whose imports may have led elsewhere, are
 * read as they were. For all others the present imports still hold.
 */
export function factsAt(projectRoot: string, changes: Changes, imports: readonly FileImport[]): BaseFacts {
  const listed = splitGitPaths(git(projectRoot, ['ls-tree', '-r', '-z', '--name-only', changes.commit]));
  const files = withoutOutput(listed).filter(isEngineSource);
  const settings = changes.all.filter((file) => RESOLUTION_SETTINGS.test(file));
  const existed = new Set(files);
  const changed = changes.all.filter((file) => existed.has(file));
  const reread = new Set(settings.length > 0 ? files : changed);
  for (const { file, target, destination } of imports)
    if (existed.has(file) && (destination === 'nowhere' || (target && changes.added.has(target)))) reread.add(file);
  const measured = measure(
    projectRoot,
    files,
    [...reread],
    olderVersions(projectRoot, changes, [...changed, ...settings]),
  );
  const isChanged = new Set(changed);
  return {
    files,
    functions: measured.filter(({ path }) => isChanged.has(path)).flatMap(functionRows),
    imports: [
      ...imports.filter(({ file }) => existed.has(file) && !reread.has(file)),
      ...measured.flatMap((file) => importRows(file, changes.added)),
    ],
  };
}

/** The text files had. Settings that did not exist yet are empty, which the engine takes as absent. */
function olderVersions(projectRoot: string, { commit }: Changes, files: readonly string[]): Map<string, string> {
  const older = new Map<string, string>();
  for (const [file, before] of readBaseContents({ projectRoot, base: commit, relativePaths: files })) {
    if (before.state === 'unavailable') throw new Error(`Cannot read ${file} at ${commit}: ${before.reason}`);
    older.set(file, before.state === 'present' ? before.content : '');
  }
  return older;
}

interface MeasuredFile {
  path: string;
  functions: MeasuredFunction[];
  imports: {
    line: number;
    form: number;
    types_only: boolean;
    leads: number;
    target: string;
    specifier: string;
    probed: string;
  }[];
}

interface MeasuredFunction {
  name: string;
  line: number;
  column: number;
  end_line: number;
  end_column: number;
  traits: number;
  cyclomatic: number;
  cognitive: number;
  tokens: number;
  whole: number;
  body: number;
  shape: number;
}

function measure(
  projectRoot: string,
  files: readonly string[],
  wanted: readonly string[],
  older: ReadonlyMap<string, string>,
): MeasuredFile[] {
  if (wanted.length === 0) return [];
  const output = runEngineOnFiles(
    [
      ['all', pathPerLine(files)],
      ['wanted', pathPerLine(wanted)],
      ...[...older].map(([file, text]) => [join('older', file), text] as const),
    ],
    (folder) => ['measure', projectRoot, join(folder, 'all'), join(folder, 'wanted'), '--older', join(folder, 'older')],
  );
  return JSON.parse(output) as MeasuredFile[];
}

const functionRows = ({ path, functions }: MeasuredFile): FunctionRow[] =>
  functions.map(({ line, column, end_line: endLine, end_column: endColumn, ...measures }) => ({
    ...measures,
    id: 0,
    file: path,
    symbolId: null,
    startLine: line,
    startColumn: column,
    endLine,
    endColumn,
  }));

/** The engine looks for imported files on disk, where it also finds some that were added later. */
const importRows = ({ path, imports }: MeasuredFile, added: ReadonlySet<string>): FileImport[] =>
  imports.map(({ line, form, types_only: typesOnly, leads, target, specifier, probed }) =>
    importOf({
      file: path,
      line,
      form,
      typesOnly: Number(typesOnly),
      leads: added.has(target) ? 3 : leads,
      target: target === '' || added.has(target) ? null : target,
      specifier,
      probed: added.has(target) ? `-${target}` : probed,
    }),
  );

const git = (projectRoot: string, args: readonly string[]): string =>
  execFileSync('git', args, {
    cwd: projectRoot,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
