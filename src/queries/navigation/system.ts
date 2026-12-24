import { isAbsolute, relative } from 'node:path';
import { groupBy } from '../../domain/group-by.js';
import type { ScipDatabase } from '../../storage/db.js';
import { indexedDocumentPaths } from '../../storage/scip-documents.js';
import { fileGraph } from '../../symbols/file-dep-graph.js';
import { architectureBoundaryForFile } from '../../domain/architecture-config.js';

/** A folder, a file, or a boundary the project declares, and what it depends on. */
export interface SystemPart {
  name: string;
  files: number;
  dependsOn: SystemLink[];
  usedBy: SystemLink[];
}

export interface SystemLink {
  name: string;
  /** Pairs of files behind it. */
  files: number;
}

export interface SystemMap {
  /** The folder or boundary shown, or nothing for the whole project. */
  of: string | null;
  basis: 'boundaries' | 'folders';
  files: number;
  parts: SystemPart[];
}

/** The parts of a project, or of one folder or boundary in it, and how they depend on each other. */
export function system(db: ScipDatabase, selector?: string): SystemMap {
  const { architecture, projectRoot } = db.config;
  const code = indexedDocumentPaths(db).filter((file) => !file.endsWith('.json'));
  const boundaryOf = (file: string): string | null => architectureBoundaryForFile(architecture, file);
  if (selector === undefined && architecture?.boundaries.length) {
    const outside = folderParts(
      code.filter((file) => !boundaryOf(file)),
      MOST_PARTS - architecture.boundaries.length,
    );
    return mapOf(db, null, 'boundaries', code, (file) => boundaryOf(file) ?? outside(file));
  }
  const folder = selector === undefined ? '' : folderNamed(code, projectRoot, selector);
  if (folder !== null) {
    const files = folder ? code.filter((file) => file.startsWith(`${folder}/`)) : code;
    const partOf = folderParts(files);
    return mapOf(db, folder || null, 'folders', files, (file) =>
      folder && !file.startsWith(`${folder}/`) ? branch(file, folder) : partOf(file),
    );
  }
  const owned = code.filter((file) => boundaryOf(file) === selector);
  if (owned.length === 0) throw new Error(`No indexed folder or declared boundary is called ${selector}.`);
  const partOf = folderParts(owned);
  const inside = new Set(owned);
  return mapOf(db, selector!, 'folders', owned, (file) =>
    inside.has(file) ? partOf(file) : (boundaryOf(file) ?? file.split('/')[0]!),
  );
}

function mapOf(
  db: ScipDatabase,
  of: string | null,
  basis: SystemMap['basis'],
  files: readonly string[],
  partOf: (file: string) => string,
): SystemMap {
  const parts = new Map(
    [...groupBy(files, partOf)].map(([name, members]) => [
      name,
      { files: members.length, dependsOn: new Map<string, number>(), usedBy: new Map<string, number>() },
    ]),
  );
  const add = (links: Map<string, number> | undefined, name: string): void => {
    links?.set(name, (links.get(name) ?? 0) + 1);
  };
  for (const [file, targets] of fileGraph(db)) {
    const from = partOf(file);
    for (const target of targets) {
      const to = partOf(target);
      if (from === to) continue;
      add(parts.get(from)?.dependsOn, to);
      add(parts.get(to)?.usedBy, from);
    }
  }
  return {
    of,
    basis,
    files: files.length,
    parts: [...parts]
      .map(([name, part]) => ({
        name,
        files: part.files,
        dependsOn: linksBySize(part.dependsOn),
        usedBy: linksBySize(part.usedBy),
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
}

const linksBySize = (links: ReadonlyMap<string, number>): SystemLink[] =>
  [...links]
    .map(([name, files]) => ({ name, files }))
    .sort((left, right) => right.files - left.files || left.name.localeCompare(right.name));

/** A folder by its path, or by the end of its path when only one folder ends that way. */
function folderNamed(files: readonly string[], projectRoot: string, selector: string): string | null {
  const path = (isAbsolute(selector) ? relative(projectRoot, selector) : selector)
    .replaceAll('\\', '/')
    .replace(/^\.\/|\/+$/g, '');
  if (path === '' || path === '.') return '';
  if (files.some((file) => file.startsWith(`${path}/`))) return path;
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

/** Enough parts to tell what is where, few enough to read. */
const MOST_PARTS = 30;

/**
 * Divides files by folder. The largest part is divided further until all parts
 * are of a similar size or there are too many to read.
 */
function folderParts(files: readonly string[], most = MOST_PARTS): (file: string) => string {
  let parts: Folder[] = [{ depth: 0, files }];
  const fair = Math.max(1, files.length / Math.max(1, most));
  for (;;) {
    parts.sort((left, right) => right.files.length - left.files.length);
    const at = parts.findIndex(
      (part) => part.files.length > fair && (parts.length === 1 || parts.length - 1 + divided(part).length <= most),
    );
    if (at === -1) break;
    parts = [...parts.slice(0, at), ...divided(parts[at]!), ...parts.slice(at + 1)];
  }
  const names = new Map(parts.flatMap((part) => part.files.map((file) => [file, nameOf(part)])));
  return (file) => names.get(file) ?? file.split('/')[0]!;
}

interface Folder {
  /** How many steps of the path its files share. */
  depth: number;
  /** Only the files right in the folder. */
  loose?: boolean;
  files: readonly string[];
}

const steps = (file: string, depth: number): string => file.split('/').slice(0, depth).join('/');

const nameOf = ({ depth, loose, files }: Folder): string =>
  files.length === 1
    ? files[0]!
    : [...files[0]!.split('/').slice(0, depth), ...(loose ? [depth === 0 ? './*' : '*'] : [])].join('/') || '.';

/** The folders inside one, and the files that are in none of them as one more part. */
function divided({ depth, files }: Folder): Folder[] {
  const inFolder = files.filter((file) => file.split('/').length > depth + 1);
  const loose = files.filter((file) => file.split('/').length <= depth + 1);
  if (inFolder.length === 0) return files.map((file) => ({ depth, files: [file] }));
  return [
    ...[...groupBy(inFolder, (file) => steps(file, depth + 1)).values()].map((group) => ({
      depth: depth + 1,
      files: group,
    })),
    ...(loose.length > 0 ? [{ depth, loose: true, files: loose }] : []),
  ];
}
