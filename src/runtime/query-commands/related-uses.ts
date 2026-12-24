import type { RelatedMember } from '../../queries/index.js';
import { count } from '../../domain/wording.js';
import { displayLine, titled } from '../command-kit/render.js';
import { fewRows, fileTree, linesPerFile } from './file-tree.js';

/** More than this many lines with the same name say little about one method. */
const LINES = 20;
/** Members of other types named before `--full`. */
const MEMBERS = 8;

/** Lines that use the name of a method on a value of unknown type. */
export function possibleRows(possible: readonly { relativePath: string; line: number }[], full: boolean): string[] {
  if (possible.length === 0) return [];
  const what = `${count(possible.length, 'more line')} ${possible.length === 1 ? 'uses' : 'use'} the name on a value whose type is not known`;
  if (possible.length > LINES && !full) return [`${what} (--full)`];
  return [
    `${what}, so it may be this one:`,
    ...fileTree(linesPerFile(possible.map(({ relativePath, line }) => ({ file: relativePath, line })))),
  ];
}

/** What another type that declares the same member is to it. */
export const ALSO = { above: 'Uses may also go through', below: 'Also declared by' } as const;

/** The same member in other types, whose uses are not among those shown. */
export const relatedRows = (related: readonly RelatedMember[], full: boolean): string[] =>
  (['above', 'below'] as const).flatMap((place) =>
    titled(
      `${ALSO[place]}:`,
      fewRows(
        related.filter((member) => member.place === place),
        full ? Infinity : MEMBERS,
        'type',
        ({ file }) => file,
        ({ line, shortName, symbol, uses }) =>
          `${displayLine(line)} ${shortName}${symbol === null ? ' of a class inside a function' : ''}` +
          (uses > 0 ? ` (${count(uses, 'more line')})` : ''),
      ),
    ),
  );
