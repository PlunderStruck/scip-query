import type { CallEdge } from '../../queries/index.js';
import { fewNames, fewRows, fileTree, more, perFile } from './file-tree.js';
import { displayLine } from '../command-kit/render.js';

/** Characters of a source line shown beside a call. */
const CODE = 90;

const MARKS: Readonly<Record<CallEdge['relationship'], string>> = {
  call: '',
  'possible-call': ' (maybe)',
  use: ' (passed on)',
};

export const MAYBE =
  '(maybe): the call names a member of an interface or a base class, so another implementation may run.';

export const hasMaybe = (edges: readonly CallEdge[]): boolean =>
  edges.some(({ relationship }) => relationship === 'possible-call');

/** Who uses a symbol, below the file that does, with the source line when the edge has it, which says how as well. */
export const callerRows = (edges: readonly (CallEdge & { code?: string })[], limit: number): string[] =>
  fewRows(
    edges,
    limit,
    'user',
    ({ file }) => file,
    ({ symbol, file, shortName, site, relationship, code }) =>
      [
        `${displayLine(site.line)}${symbol === file ? '' : ` ${shortName}`}${code && relationship === 'use' ? '' : MARKS[relationship]}`,
        ...(code ? [clip(code)] : []),
      ].join('  '),
  );

/** What a symbol calls, beside the file that declares it, each with the line of its first call. */
export function calleeRows(edges: readonly CallEdge[], limit: number): string[] {
  const files = perFile(
    edges.slice(0, limit),
    ({ file }) => file,
    ({ shortName, site, relationship }) => `${shortName} ${displayLine(site.line)}${MARKS[relationship]}`,
  ).map(({ file, rows }) => ({ file, text: fewNames(rows, Infinity) }));
  return [...fileTree(files), ...more(edges.length - limit, 'callee')];
}

const clip = (code: string): string => (code.length > CODE ? `${code.slice(0, CODE - 1)}…` : code);
