import { isGenerated } from '../../analysis/generated.js';
import { groupBy } from '../../domain/group-by.js';
import type { ScipDatabase } from '../../storage/db.js';
import { fileGraph } from '../../symbols/file-dep-graph.js';
import { offersOf, type MapOffer } from './offers.js';

/** A folder, a file, or a boundary the project declares, and what it depends on. */
export interface MapPart {
  name: string;
  files: number;
  /** What it declares and other parts use, most used first. */
  offers: MapOffer[];
  dependsOn: MapLink[];
  usedBy: MapLink[];
}

export interface MapLink {
  name: string;
  /** Pairs of files behind it. */
  files: number;
}

/**
 * How the parts depend on each other. Files that belong to no part are left out, as users too. What a tool wrote links
 * parts as well, such as an index file, but nobody asks what is in there.
 */
export function partsOf(db: ScipDatabase, files: readonly string[], partOf: (file: string) => string | null) {
  const links = new Links();
  for (const [file, targets] of fileGraph(db)) {
    const from = partOf(file);
    if (from !== null) for (const target of targets) links.add(from, partOf(target));
  }
  const offers = offersOf(db, (file) => (isGenerated(db, file) ? null : partOf(file)));
  return [...groupBy(files, (file) => partOf(file)!)]
    .map(
      ([name, members]): MapPart => ({
        name,
        files: members.length,
        offers: offers.get(name) ?? [],
        dependsOn: links.from(name),
        usedBy: links.into(name),
      }),
    )
    .sort((left, right) => left.name.localeCompare(right.name));
}

class Links {
  readonly #dependsOn = new Map<string, Map<string, number>>();
  readonly #usedBy = new Map<string, Map<string, number>>();

  add(from: string, to: string | null): void {
    if (to === null || to === from) return;
    count(this.#dependsOn, from, to);
    count(this.#usedBy, to, from);
  }

  from = (name: string): MapLink[] => bySize(this.#dependsOn.get(name));
  into = (name: string): MapLink[] => bySize(this.#usedBy.get(name));
}

function count(links: Map<string, Map<string, number>>, name: string, other: string): void {
  const known = links.get(name) ?? new Map<string, number>();
  known.set(other, (known.get(other) ?? 0) + 1);
  links.set(name, known);
}

const bySize = (links: ReadonlyMap<string, number> = new Map()): MapLink[] =>
  [...links]
    .map(([name, files]) => ({ name, files }))
    .sort((left, right) => right.files - left.files || left.name.localeCompare(right.name));

/** Two parts that depend on each other, the weaker direction second: it is the one to cut. */
export interface MutualParts {
  parts: [string, string];
  files: [number, number];
}

/** Every two parts that depend on each other, those with the strongest weaker direction first. */
export function mutualParts(parts: readonly MapPart[]): MutualParts[] {
  const found: MutualParts[] = [];
  for (const { name, dependsOn, usedBy } of parts)
    for (const { name: other, files } of dependsOn) {
      const back = usedBy.find((link) => link.name === other)?.files;
      if (back === undefined || files < back || (files === back && name > other)) continue;
      found.push({ parts: [name, other], files: [files, back] });
    }
  return found.sort((left, right) => right.files[1] - left.files[1] || right.files[0] - left.files[0]);
}

/** Enough parts to tell what is where, few enough to read. */
export const MOST_PARTS = 30;

/**
 * Divides files by folder. The largest part is divided further until all parts
 * are of a similar size or there are too many to read. Another file belongs to
 * the part of its folder, or else to the folder that would be a part.
 */
export function folderParts(files: readonly string[], most = MOST_PARTS): (file: string) => string {
  if (files.length === 0) return (file) => steps(file, 1);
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
  const names = new Map(parts.flatMap((part) => part.files.map((file) => [file, folderName(part)])));
  const folders = new Map(parts.map((part) => [folderKey(part), folderName(part)]));
  return (file) => names.get(file) ?? placeAmong(folders, file);
}

function placeAmong(folders: ReadonlyMap<string, string>, file: string): string {
  const last = file.split('/').length - 1;
  for (let depth = last; depth >= 0; depth--) {
    const folder = steps(file, depth);
    const [whole, direct] = [folders.get(folder), folders.get(`${folder}/*`)];
    if (whole !== undefined) return whole;
    if (direct !== undefined) return depth === last ? direct : steps(file, depth + 1);
  }
  return steps(file, 1);
}

interface Folder {
  /** How many steps of the path its files share. */
  depth: number;
  /** Only the files right in the folder. */
  loose?: boolean;
  files: readonly string[];
}

const steps = (file: string, depth: number): string => file.split('/').slice(0, depth).join('/');

const folderName = ({ depth, loose, files }: Folder): string =>
  files.length === 1
    ? files[0]!
    : [...files[0]!.split('/').slice(0, depth), ...(loose ? [depth === 0 ? './*' : '*'] : [])].join('/') || '.';

const folderKey = ({ depth, loose, files }: Folder): string => `${steps(files[0]!, depth)}${loose ? '/*' : ''}`;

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
