/** Finds files and members by name in the text of a project: in comments, settings, scripts, templates and strings. */
import { join } from 'node:path';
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

/**
 * Where something names each of these files by its folder and name, as `hash/md4` or `hash/md4.ts`. `isKnown` says that
 * a line leads somewhere already.
 */
export function fileMentions(
  root: string,
  files: readonly string[],
  isKnown: (mention: Mention) => boolean,
): Map<string, Mention> {
  const named = new Map<string, string[]>();
  for (const file of files) for (const name of shortNames(file)) named.set(name, [...(named.get(name) ?? []), file]);
  const own = new Set(files);
  const found = new Map<string, Mention>();
  for (const { file, line, name } of places(root, named.keys())) {
    if (own.has(file) || isKnown({ file, line })) continue;
    for (const target of named.get(name)!) if (!found.has(target)) found.set(target, { file, line });
  }
  return found;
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

/** The last folder and the name without its ending. A folder can also stand for the `index` in it. */
function shortNames(file: string): string[] {
  const steps = file.split('/');
  if (steps.length === 1) return [file];
  const last = steps.at(-1)!.replace(ENDING, '');
  const name = `${steps.at(-2)!}/${last}`;
  return last === 'index' && steps.length > 2 ? [name, steps.slice(-3, -1).join('/')] : [name];
}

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
