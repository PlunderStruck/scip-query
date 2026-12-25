import { classifyFile } from '../../domain/file-kind.js';
import { groupBy } from '../../domain/group-by.js';
import { escapeRegExp } from '../../domain/text-pattern.js';
import { count } from '../../domain/wording.js';
import type { RefResult } from '../../queries/navigation/refs.js';
import { displayLine } from '../command-kit/render.js';
import { fewFiles, fileTree, more, type FileEntry } from './file-tree.js';

/** Up to this many uses are printed with their code, which costs less than opening the files. */
export const WITH_CODE = 40;

/** Lines that use something, those in tests last. `name` is what they call it, and `says` what one or many of them do. */
export function usesRows(
  uses: readonly RefResult[],
  name: string,
  limit: number,
  says: readonly [one: string, many: string] = ['uses it', 'use it'],
): string[] {
  if (uses.length === 0) return ['Nothing uses it for certain.'];
  const ordered = [...uses].sort((left, right) => Number(isTest(left)) - Number(isTest(right)));
  const shown = ordered.slice(0, limit);
  const files = groupBy(shown, ({ relativePath }) => relativePath);
  const others = [...new Set(ordered.map(({ relativePath }) => relativePath))].filter((file) => !files.has(file));
  const entry = (file: string, own: readonly RefResult[]): FileEntry =>
    uses.length <= WITH_CODE ? codeEntry(file, own, name) : lineEntry(file, own);
  return [
    `${count(uses.length, 'line')} in ${count(files.size + others.length, 'file')} ${says[uses.length === 1 ? 0 : 1]}`,
    ...fileTree([...files].map(([file, own]) => entry(file, own))),
    ...more(uses.length - shown.length, 'line'),
    ...(others.length > 0 ? ['Other files that use it:', ...fewFiles(others)] : []),
  ];
}

const isTest = ({ relativePath }: RefResult): boolean => classifyFile(relativePath) === 'test';

/** The uses in one file: those at module level beside its name, the others below, one row per declaration around them. */
function lineEntry(file: string, uses: readonly RefResult[]): FileEntry {
  const places = groupBy(uses, ({ enclosing = '' }) => enclosing);
  const text = places.has('') ? linesByUse(places.get('')!) : undefined;
  const rows = [...places].flatMap(([place, own]) => (place ? [`${place}: ${linesByUse(own)}`] : []));
  const whole = [...(text ? [text] : []), ...rows].join('; ');
  return whole.length <= BRIEF ? { file, text: whole } : { file, text, rows };
}

/** Characters that fit beside the name of a file. */
const BRIEF = 60;

/** `call 12, 40; import 3` */
const linesByUse = (uses: readonly RefResult[]): string =>
  [...groupBy(uses, ({ use = 'reference' }) => use)]
    .map(([use, own]) => `${use} ${own.map(({ line }) => displayLine(line)).join(', ')}`)
    .join('; ');

/** The same with the code of each line, below the declaration around it. Imports and exports beside the name of the file. */
function codeEntry(file: string, uses: readonly RefResult[], name: string): FileEntry {
  const row = ({ line, code }: RefResult): string => `${displayLine(line)}  ${around(name, code)}`;
  const passedOn = uses.filter(({ use }) => use === 'import' || use === 'export');
  const places = groupBy(
    uses.filter((one) => !passedOn.includes(one)),
    ({ code, enclosing = '' }) => (declares(code, enclosing) ? '' : enclosing),
  );
  return {
    file,
    ...(passedOn.length > 0 ? { text: linesByUse(passedOn) } : {}),
    rows: [...places].flatMap(([place, own]) =>
      place ? [`in ${place}`, ...own.map((one) => `  ${row(one)}`)] : own.map(row),
    ),
  };
}

const LONGEST = 120;

/** A line of code, or the part of a long one where a name is. */
function around(name: string, text: string): string {
  if (text.length <= LONGEST) return text;
  const at = Math.max(0, wordAt(text, name));
  const from = Math.max(0, Math.min(at - LONGEST / 2, text.length - LONGEST));
  const part = text.slice(from, from + LONGEST);
  return `${from > 0 ? '…' : ''}${part}${from + LONGEST < text.length ? '…' : ''}`;
}

const wordAt = (text: string, word: string): number =>
  new RegExp(`(?<![\\w$])${escapeRegExp(word)}(?![\\w$])`).exec(text)?.index ?? -1;

/** Whether a line says itself what it is in, as `const cleanups: Map<Effect, Cleanup> = …` does. */
const declares = (line: string, place: string): boolean =>
  /(?:const|let|var|function|class|interface|type|enum)\s+([\w$]+)/.exec(line)?.[1] === place.replace(/\(\)$/, '');
