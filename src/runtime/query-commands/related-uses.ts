import type { RelatedMember } from '../../queries/index.js';
import { groupBy } from '../../domain/group-by.js';
import { count } from '../../domain/wording.js';
import { displayLine } from '../command-kit/render.js';
import { fewNames, fileTree } from './file-tree.js';

/** More than this many lines with the same name say little about one method. */
const LINES = 20;
/** Members of other types named before `--full`. */
const MEMBERS = 8;

/** Lines that use the name of a method on a value of unknown type. */
export function possibleRows(possible: readonly { relativePath: string; line: number }[], full: boolean): string[] {
  if (possible.length === 0) return [];
  const what = `${count(possible.length, 'more line')} ${possible.length === 1 ? 'uses' : 'use'} the name on a value whose type is not known`;
  if (possible.length > LINES && !full) return [`${what} (--full)`];
  const files = groupBy(possible, ({ relativePath }) => relativePath);
  return [
    `${what}, so it may be this one:`,
    ...fileTree(
      [...files].map(([file, lines]) => ({ file, text: lines.map(({ line }) => displayLine(line)).join(', ') })),
    ),
  ];
}

/** The same member in other types, whose uses are not among those shown. */
export function relatedRows(related: readonly RelatedMember[], full: boolean): string[] {
  const rows = (what: string, place: RelatedMember['place']): string[] => {
    const names = related
      .filter((member) => member.place === place)
      .map(({ shortName, uses }) => (uses > 0 ? `${shortName} (${count(uses, 'more line')})` : shortName));
    return names.length > 0 ? [`${what} ${fewNames(names, full ? Infinity : MEMBERS)}`] : [];
  };
  return [...rows('Uses may also go through', 'above'), ...rows('Also declared by', 'below')];
}
