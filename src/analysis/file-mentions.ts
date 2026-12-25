/** Finds files and members by name in the text of a project: in comments, settings, scripts, templates and strings. */
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { groupBy } from '../domain/group-by.js';
import { pathPerLine, runEngineOnFiles } from '../platform/engine.js';
import { projectFiles } from '../platform/project-listing.js';

export interface Mention {
  file: string;
  /** Zero-based. */
  line: number;
}

interface Place extends Mention {
  /** In UTF-16 units. */
  column: number;
  name: string;
  /** Its line starts as one of a comment does. */
  remark: boolean;
}

/** What is written for people, and lists that tools write down for themselves. */
const LEFT_OUT = /\.(?:md|txt|rst|map|snap|lock|tsbuildinfo)$|-lock\.[^/]*$/;
const ENDING = /\.[cm]?[jt]sx?$/;

export interface FolderMention extends Mention {
  folder: string;
}

/**
 * Where something names each of these files by its folder and name, as `hash/md4` or `hash/md4.ts`, and where one of
 * these folders, as `server/jobs`, `server/jobs/` or `server/jobs/*`. A folder name of one step says too little.
 * `isKnown` says that a line leads to a file already, and `isCode` that what a file says of folders is known. With
 * `byFolder`, `"user-admin"` can stand for `user-admin/index.ts`.
 */
export function pathMentions(
  root: string,
  { files, folders, byFolder }: { files: readonly string[]; folders: readonly string[]; byFolder: boolean },
  { isKnown, isCode }: { isKnown: (mention: Mention) => boolean; isCode: (file: string) => boolean },
): { files: Map<string, Mention>; folders: FolderMention[] } {
  const filesNamed = filesByName(files, byFolder);
  const foldersNamed = groupBy(
    folders.filter((folder) => folder.includes('/')),
    (folder) => folder.split('/').slice(-2).join('/'),
  );
  const own = new Set(files);
  const paths = new WrittenPaths(root);
  const found = new Map<string, Mention>();
  const filesAt = (place: Place): string[] =>
    own.has(place.file) || isKnown(place)
      ? []
      : (filesNamed.get(place.name) ?? []).filter((file) => !found.has(file) && paths.mayLeadTo(place, file));
  const foldersAt = (place: Place): string[] =>
    isCode(place.file) ? [] : paths.foldersAt(place, foldersNamed.get(place.name) ?? []);

  const foundFolders: FolderMention[] = [];
  for (const place of places(root, new Set([...filesNamed.keys(), ...foldersNamed.keys()]))) {
    const { file, line } = place;
    for (const target of filesAt(place)) found.set(target, { file, line });
    for (const folder of foldersAt(place)) foundFolders.push({ file, line, folder });
  }
  return { files: found, folders: foundFolders };
}

function filesByName(files: readonly string[], byFolder: boolean): Map<string, string[]> {
  const named = new Map<string, string[]>();
  for (const file of files)
    for (const name of [...shortNames(file), ...(byFolder ? folderName(file) : [])])
      named.set(name, [...(named.get(name) ?? []), file]);
  return named;
}

/** A path without the brackets and the full stop around it. Those in `app/(shop)/[id]` are its own. */
function unwrapped(path: string): string {
  let inside = path.replace(/\.+$/, '');
  while (/^[([]/.test(inside) && !/^(?:\([^()/]*\)|\[+[^[\]/]*\]+)(?:\/|$|\.\w)/.test(inside)) inside = inside.slice(1);
  while (/[)\]]$/.test(inside) && inside.split(/[)\]]/).length > inside.split(/[([]/).length)
    inside = inside.slice(0, -1).replace(/\.+$/, '');
  return inside;
}

/** `packages/shop/src/index.ts` ends like the `src/index.ts` of every other package, and names only one of them. */
class WrittenPaths {
  /** Places come file by file, so that one is enough to remember. */
  #lines: { file: string; all: readonly string[] } | undefined;
  readonly #ending = new Map<string, ReadonlySet<string>>();

  constructor(private readonly root: string) {}

  mayLeadTo(place: Place, target: string): boolean {
    if (place.name === posix.basename(target)) return this.#isBesides(place, target);
    if (folderName(target).includes(place.name)) return this.#isQuoted(place);
    const path = this.#pathAt(place);
    if (path === null) return false;
    const exact = [posix.join(posix.dirname(place.file), path), posix.normalize(path)].flatMap(
      (one) => this.#files.get(one) ?? [],
    );
    if (exact.length > 0) return exact.includes(target);
    const known = this.#thatEndIn(path.replace(/^(?:\.*\/)+/, ''));
    return known.size === 0 || known.has(target);
  }

  /** Which of some folders that end in a name a place means. */
  foldersAt(place: Place, alike: readonly string[]): string[] {
    const path = alike.length === 0 ? null : this.#pathAt(place);
    // `/create/custom` is an address.
    if (path === null || path.startsWith('/')) return [];
    const exact = [posix.join(posix.dirname(place.file), path), posix.normalize(path)].filter((one) =>
      alike.includes(one),
    );
    const ending = `/${path.replace(/^(?:\.*\/)+/, '')}`;
    return exact.length > 0 ? exact : alike.filter((folder) => folder.endsWith(ending));
  }

  /** The whole path that a name ends, without the ending of a file. Null when the path goes on to something else. */
  #pathAt({ file, line, column }: Place): string | null {
    const text = this.#line(file, line);
    const [before] = /[\w@.()[\]+/-]*$/.exec(text.slice(0, column))!;
    const [last, goesOn] = /^[\w@.()[\]+-]*(\/[\w@.([+-])?/.exec(text.slice(column))!;
    if (goesOn) return null;
    return unwrapped(`${before}${last}`).replace(ENDING, '');
  }

  /** Whether a file is named by one next to it, and not in a comment. */
  #isBesides({ file, line, column, name, remark }: Place, target: string): boolean {
    const text = this.#line(file, line);
    const around = [text[column - 1], text[column + name.length]];
    return (
      !remark && posix.dirname(file) === posix.dirname(target) && !around.some((one) => one && /[\w./-]/.test(one))
    );
  }

  /** Whether a name is all that a string holds. */
  #isQuoted({ file, line, column, name }: Place): boolean {
    const [before, after] = [column - 1, column + name.length].map((at) => this.#line(file, line)[at]);
    return before !== undefined && before === after && /["'`]/.test(before);
  }

  #line(file: string, line: number): string {
    if (this.#lines?.file !== file)
      this.#lines = { file, all: readFileSync(join(this.root, file), 'utf8').split('\n') };
    return this.#lines.all[line] ?? '';
  }

  #thatEndIn(path: string): ReadonlySet<string> {
    if (!this.#ending.has(path)) {
      const all = [...this.#files].filter(([stem]) => stem === path || stem.endsWith(`/${path}`));
      this.#ending.set(path, new Set(all.flatMap(([, files]) => files)));
    }
    return this.#ending.get(path)!;
  }

  /** Code files by their paths without an ending. A folder stands for its `index` as well. */
  get #files(): ReadonlyMap<string, readonly string[]> {
    if (this.#filesOnce) return this.#filesOnce;
    const files = new Map<string, string[]>();
    const add = (stem: string, file: string): void => void files.set(stem, [...(files.get(stem) ?? []), file]);
    for (const file of projectFiles(this.root)) {
      if (!ENDING.test(file)) continue;
      const stem = file.replace(ENDING, '');
      add(stem, file);
      if (stem.endsWith('/index')) add(posix.dirname(stem), file);
    }
    return (this.#filesOnce = files);
  }
  #filesOnce?: ReadonlyMap<string, readonly string[]>;
}

/**
 * Which of these names stand somewhere as `.name` or at the start of a string. `isKnown` says that the name there is
 * known to stand for something. What comments say does not count.
 */
export function memberMentions(
  root: string,
  names: Iterable<string>,
  isKnown: (place: Mention & { column: number }) => boolean,
): Set<string> {
  const found = new Set<string>();
  for (const place of places(root, names))
    if (!place.remark && !found.has(place.name) && !isKnown(place)) found.add(place.name);
  return found;
}

/** The whole name, and the last folder with the name without its ending. A folder can also stand for the `index` in it. */
function shortNames(file: string): string[] {
  const steps = file.split('/');
  const whole = steps.at(-1)!;
  if (steps.length === 1) return [whole];
  const last = whole.replace(ENDING, '');
  const names = [whole, `${steps.at(-2)!}/${last}`];
  return last === 'index' && steps.length > 2 ? [...names, steps.slice(-3, -1).join('/')] : names;
}

/** The folder that an `index` stands in, when its name says more than a word such as `button` does. */
const folderName = (file: string): string[] => /([\w@.]+-[\w@.-]+)\/index\.\w+$/.exec(file)?.slice(1) ?? [];

/** Every place that names one of these, file by file. */
function* places(root: string, asked: Iterable<string>): Iterable<Place> {
  const names = [...asked];
  if (names.length === 0) return;
  const files = projectFiles(root).filter((file) => !LEFT_OUT.test(file) && !file.includes('\n'));
  const output = runEngineOnFiles(
    [
      ['files', pathPerLine(files)],
      ['names', names.join('\n')],
    ],
    (folder) => ['named', root, join(folder, 'files'), join(folder, 'names')],
  );
  const numbers = JSON.parse(output) as number[];
  for (let at = 0; at < numbers.length; at += 5) {
    const [file, line, column, name, remark] = numbers.slice(at, at + 5) as [number, number, number, number, number];
    yield { file: files[file]!, line, column, name: names[name]!, remark: remark === 1 };
  }
}
