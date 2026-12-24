import { groupBy } from '../../domain/group-by.js';
import { count } from '../../domain/wording.js';
import { displayLine } from '../command-kit/render.js';

/** A file and what there is to say about it: a text beside its name, or rows that each begin with a line number. */
export interface FileEntry {
  file: string;
  text?: string;
  rows?: readonly string[];
}

/** Files listed before `--full` when nothing but their names is printed. */
export const FILES = 60;

/** Lists files under their folder, so that a path many of them share is written once. Folders keep the order of their first file. */
export function fileTree(entries: readonly FileEntry[], indent = '  '): string[] {
  return [...groupBy(entries, folderOf)].flatMap(([folder, files]) => {
    if (files.length === 1) return entryLines(files[0]!, files[0]!.file, indent);
    const bare = files.filter(({ text, rows }) => !text && !rows?.length);
    const names = bare.map(({ file }) => file.slice(folder.length)).join(', ');
    if (bare.length === files.length) return [`${indent}${folder ? `${folder}: ` : ''}${names}`];
    const inner = folder ? `${indent}  ` : indent;
    return [
      ...(folder ? [`${indent}${folder}`] : []),
      ...files
        .filter((one) => !bare.includes(one))
        .flatMap((one) => entryLines(one, one.file.slice(folder.length), inner)),
      ...(names ? [`${inner}${names}`] : []),
    ];
  });
}

/** The first files of a list, and how many more there are. */
export const fewEntries = (entries: readonly FileEntry[], limit: number, indent = '  '): string[] => [
  ...fileTree(entries.slice(0, limit), indent),
  ...more(entries.length - limit, 'file', indent),
];

/** The same for files there is nothing to say about. */
export const fewFiles = (files: readonly string[], limit = FILES, indent = '  '): string[] =>
  fewEntries(
    files.map((file) => ({ file })),
    limit,
    indent,
  );

/** Lines without a word about them, `src/a.ts:3, 14`. They are zero-based. */
export const linesPerFile = (places: readonly { file: string; line: number }[]): FileEntry[] =>
  [...groupBy(places, ({ file }) => file)].map(([file, own]) => ({
    file,
    rows: [own.map(({ line }) => displayLine(line)).join(', ')],
  }));

/** The innermost folder that holds all the files, with a slash at its end, or nothing. */
export function commonFolder(files: readonly string[]): string {
  let folder = files[0]!.slice(0, files[0]!.lastIndexOf('/') + 1);
  while (folder && !files.every((file) => file.startsWith(folder)))
    folder = folder.slice(0, folder.lastIndexOf('/', folder.length - 2) + 1);
  return folder;
}

/** The first rows of a list below the files they are about, and how many more there are. */
export const fewRows = <Row>(
  rows: readonly Row[],
  limit: number,
  noun: string,
  fileOf: (row: Row) => string,
  text: (row: Row) => string,
): string[] => [...fileTree(perFile(rows.slice(0, limit), fileOf, text)), ...more(rows.length - limit, noun)];

/** What a list leaves out, and how to get it. */
export const more = (omitted: number, noun: string, indent = '  ', nouns = `${noun}s`): string[] =>
  omitted > 0 ? [`${indent}… ${count(omitted, `more ${noun}`, `more ${nouns}`)} (--full)`] : [];

function entryLines({ text, rows = [] }: FileEntry, name: string, indent: string): string[] {
  // `a.ts:12 name`, and `a.ts  name: 12` for a row that begins with something else.
  if (rows.length === 1 && !text) return [`${indent}${name}${/^\d/.test(rows[0]!) ? ':' : '  '}${rows[0]}`];
  return [`${indent}${name}${text ? `  ${text}` : ''}`, ...rows.map((row) => `${indent}  ${row}`)];
}

const folderOf = ({ file }: FileEntry): string => file.slice(0, file.lastIndexOf('/') + 1);

/** Puts rows about the same file together, in the order the files first come up. */
export const perFile = <Row>(
  rows: readonly Row[],
  fileOf: (row: Row) => string,
  text: (row: Row) => string,
): (FileEntry & { rows: string[] })[] =>
  [...groupBy(rows, fileOf)].map(([file, own]) => ({ file, rows: own.map(text) }));

/** `a, b, c, … 4 more` */
export const fewNames = (names: readonly string[], limit: number): string =>
  [...names.slice(0, limit), ...(names.length > limit ? [`… ${names.length - limit} more`] : [])].join(', ');
