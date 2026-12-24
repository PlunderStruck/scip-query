import { isAbsolute, relative } from 'node:path';
import { entryPoints, isExample, type EntryReason } from '../../analysis/entry-points.js';
import { sourceRole, type LeftOut } from '../../analysis/source-roles.js';
import { architectureBoundaryForFile } from '../../domain/architecture-config.js';
import { indexedDocumentPaths } from '../../storage/scip-documents.js';
import type { ScipDatabase } from '../../storage/db.js';
import { fileGraph } from '../../symbols/file-dep-graph.js';
import { resolveFile } from '../../symbols/target.js';
import { fileMap, type FileMap } from './file-map.js';
import { filesBehind } from './reaching.js';
import type { MapOffer } from './offers.js';
import { folderParts, MOST_PARTS, partsOf, type MapLink, type MapPart } from './parts.js';

/** A project, a folder or a declared boundary: its parts, how they depend on each other, and where it starts. */
export interface PartsMap {
  kind: 'project' | 'folder';
  /** The folder or boundary shown, or null for the whole project. */
  of: string | null;
  basis: 'boundaries' | 'folders';
  /** Files the parts are made of. */
  files: number;
  /** Files that are in no part unless nothing else was asked about. */
  leftOut: Record<LeftOut | 'example', number>;
  /** Their links lead to each other and, in the map of a folder, to the folders around it. */
  parts: MapPart[];
  /** What code outside uses, most used first. Empty for a whole project. */
  offers: MapOffer[];
  dependsOn: MapLink[];
  usedBy: MapLink[];
  /** Files that something else than an import loads. */
  starts: MapStart[];
}

export interface MapStart {
  file: string;
  /** Files it leads to over imports, which says how much of the project it starts. */
  behind: number;
  /**
   * `package`: published by package.json. `framework`: found by its name or folder. `launch`: named by a script,
   * a page or settings. `configured`: an entry root of `.scipquery.json`.
   */
  reason: Exclude<EntryReason, 'test' | 'tool' | 'example'>;
}

/** What is where, and how it is connected: the parts of a project or folder, or what a file declares. */
export function map(db: ScipDatabase, target?: string): PartsMap | FileMap {
  const { architecture, projectRoot } = db.config;
  const code = indexedDocumentPaths(db).filter((file) => !file.endsWith('.json'));
  const boundaryOf = (file: string): string | null => architectureBoundaryForFile(architecture, file);
  if (target === undefined && architecture?.boundaries.length) {
    const [counted, leftOut] = programAmong(db, code);
    const others = counted.filter((file) => !boundaryOf(file));
    const outside = folderParts(others, MOST_PARTS - architecture.boundaries.length);
    const whole = { of: null, basis: 'boundaries', leftOut } as const;
    return partsMap(db, whole, counted, (file) => boundaryOf(file) ?? outside(file));
  }
  const owned = target === undefined ? [] : code.filter((file) => boundaryOf(file) === target);
  if (owned.length > 0) {
    const [counted, leftOut] = programAmong(db, owned);
    return partsMap(
      db,
      { of: target!, basis: 'folders', leftOut },
      counted,
      folderParts(counted),
      (file) => boundaryOf(file) ?? file.split('/')[0]!,
    );
  }
  const folder = target === undefined ? '' : folderNamed(code, projectRoot, target);
  if (folder === null) return fileMap(db, resolveFile(db, target!));
  const below = folder ? code.filter((file) => file.startsWith(`${folder}/`)) : code;
  const [counted, leftOut] = programAmong(db, below);
  return partsMap(db, { of: folder || null, basis: 'folders', leftOut }, counted, folderParts(counted), (file) =>
    branch(file, folder),
  );
}

/** Leaves out tests, examples and generated files, except where there is nothing else. */
function programAmong(db: ScipDatabase, files: readonly string[]): [readonly string[], PartsMap['leftOut']] {
  const leftOut = { test: 0, example: 0, generated: 0 };
  const program = files.filter((file) => {
    const role = roleOf(db, file);
    if (role) leftOut[role] += 1;
    return role === null;
  });
  return program.length > 0 ? [program, leftOut] : [files, { test: 0, example: 0, generated: 0 }];
}

const roleOf = (db: ScipDatabase, file: string): keyof PartsMap['leftOut'] | null =>
  sourceRole(file, db.config.architecture) ?? (isExample(file) ? 'example' : null);

function partsMap(
  db: ScipDatabase,
  { of, basis, leftOut }: Pick<PartsMap, 'of' | 'basis' | 'leftOut'>,
  files: readonly string[],
  partOf: (file: string) => string,
  outside: (file: string) => string = (file) => file,
): PartsMap {
  const inside = new Set(files);
  const counts = (file: string): boolean => inside.has(file) || roleOf(db, file) === null;
  const named = (file: string): string | null =>
    inside.has(file) ? partOf(file) : of !== null && counts(file) ? outside(file) : null;
  const whole = of === null ? null : partsOf(db, files, (file) => (inside.has(file) ? '' : named(file)))[0]!;
  return {
    kind: of === null ? 'project' : 'folder',
    of,
    basis,
    files: files.length,
    leftOut,
    parts: partsOf(db, files, named),
    offers: whole?.offers ?? [],
    dependsOn: whole?.dependsOn ?? [],
    usedBy: whole?.usedBy ?? [],
    starts: startsAmong(db, inside),
  };
}

const NO_STARTS: ReadonlySet<EntryReason> = new Set(['test', 'tool', 'example']);

/** What starts something, that which starts the most first. A file that others import is only a start when it is published. */
function startsAmong(db: ScipDatabase, files: ReadonlySet<string>): MapStart[] {
  const code = indexedDocumentPaths(db).filter((file) => /\.[cm]?[jt]sx?$/.test(file));
  const graph = fileGraph(db);
  const imported = new Set<string>();
  for (const [file, targets] of graph)
    if (roleOf(db, file) === null) for (const target of targets) imported.add(target);
  const starts = [...entryPoints(db, code)].filter(
    ([file, reason]) =>
      files.has(file) &&
      !NO_STARTS.has(reason) &&
      (reason === 'package' || reason === 'configured' || !imported.has(file)),
  );
  const behind = filesBehind(
    graph,
    starts.map(([file]) => file),
  );
  return starts
    .map(([file, reason], at) => ({ file, behind: behind[at]!, reason: reason as MapStart['reason'] }))
    .sort((left, right) => right.behind - left.behind || (left.file < right.file ? -1 : 1));
}

/** A folder by its path, or by the end of its path when only one folder ends that way. Null when there is none. */
function folderNamed(files: readonly string[], projectRoot: string, selector: string): string | null {
  const path = (isAbsolute(selector) ? relative(projectRoot, selector) : selector)
    .replaceAll('\\', '/')
    .replace(/^\.\/|\/+$/g, '')
    // As the map of a project calls the files right in a folder.
    .replace(/(?:^|\/)\*$/, '');
  if (path === '' || path === '.') return '';
  if (files.some((file) => file.startsWith(`${path}/`))) return path;
  if (files.includes(path)) return null;
  const matches = new Set(
    files.flatMap((file) => {
      const at = `/${file}`.indexOf(`/${path}/`);
      return at === -1 ? [] : file.slice(0, at + path.length);
    }),
  );
  if (matches.size > 1) throw new Error(`${selector} could be ${[...matches].sort().join(', ')}.`);
  return [...matches][0] ?? null;
}

/** Where the way to `file` leaves the way to `folder`: its folder at that point, or the file itself. */
function branch(file: string, folder: string): string {
  const [steps, others] = [file.split('/'), folder.split('/')];
  const at = steps.findIndex((step, index) => step !== others[index]);
  return steps.slice(0, at + 1).join('/');
}
