import { groupBy } from '../../domain/group-by.js';
import { count } from '../../domain/wording.js';
import * as queries from '../../queries/index.js';
import { nameInFile } from '../../domain/scip-symbol.js';
import { classifyFile } from '../../domain/file-kind.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parseNonNegativeInteger, parsePositiveInteger } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  optionalStringArg,
  queryCommand,
  rowLimit,
  stringArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { FILES, fewFiles, fewNames, fileTree, more, type FileEntry } from './file-tree.js';
import { sections, titled } from '../command-kit/render.js';
import { failIfUnknown, nothingAbout, symbolNotice, withSymbolResolutionJson } from './symbol-resolution.js';

/** Files per distance, and names per file, printed before `--full`. */
const AFFECTED_FILES = 50;
const NAMES = 6;

/** Of more files than this, only the direct users have the names of what uses the symbol. */
const NAMED_FILES = 15;

function distanceRows(rows: readonly queries.AffectedResult[], full: boolean): string[] {
  const names = new Map<string, string[]>();
  for (const { symbol, file } of rows) {
    const known = names.get(file) ?? [];
    names.set(file, known);
    if (symbol !== file) known.push(nameInFile(symbol));
  }
  const { depth } = rows[0]!;
  const named = full || depth === 1 || names.size <= NAMED_FILES;
  const entries = [...names]
    .map(([file, own]): FileEntry => ({ file, text: named ? fewNames(own, full ? Infinity : NAMES) : '' }))
    .sort((left, right) => Number(isTest(left.file)) - Number(isTest(right.file)));
  const limit = full ? Infinity : AFFECTED_FILES;
  return [
    `${count(depth, 'step')} away: ${count(entries.length, 'file')}`,
    ...fileTree(entries.slice(0, limit)),
    ...more(entries.length - limit, 'file'),
  ];
}

const isTest = (file: string): boolean => classifyFile(file) === 'test';

const affectedCommandDescriptor = queryCommand(
  {
    id: 'affected',
    command: 'affected <symbol>',
    group: 'Before and after a change',
    description: 'Everything that could notice a change to a symbol: its users, their users, and so on',
    options: [
      option('--max-depth <n>', 'How many steps to follow (default 5)', parseNonNegativeInteger),
      option('--full', 'Follow every step, and print every file and name'),
      option('-s, --scope <path>', 'Only files at or below this path'),
    ],
    examples: ['scip-query affected parseConfig', 'scip-query affected parseConfig --scope src/api'],
  },
  {
    query: ({ db, args, opts }) => {
      const maxDepth = numberOptionValue(opts, 'maxDepth');
      const full = booleanOptionValue(opts, 'full');
      if (full && maxDepth !== undefined) throw new Error('Give --full or --max-depth, not both.');
      return queries.affected(db, stringArg(args, 0), {
        maxDepth: full ? Number.MAX_SAFE_INTEGER : maxDepth,
        scope: stringOptionValue(opts, 'scope'),
      });
    },
    toJson: ({ rows, coverage }, { db, args }) => ({
      ...withSymbolResolutionJson(db, stringArg(args, 0), rows, 'affected'),
      coverage,
    }),
    text: ({ rows, coverage }, { db, args, opts }) => {
      const asked = stringArg(args, 0);
      if (rows.length === 0) return [nothingAbout(db, asked, 'Nothing found that uses it.')];
      const distances = [...new Set(rows.map(({ depth }) => depth))];
      const files = new Set(rows.map(({ file }) => file)).size;
      return [
        ...symbolNotice(db, asked),
        [`${count(rows.length, 'symbol')} in ${count(files, 'file')} could notice a change.`, ...coverage.reasons].join(
          ' ',
        ),
        ...distances.flatMap((at) =>
          distanceRows(
            rows.filter(({ depth }) => depth === at),
            booleanOptionValue(opts, 'full'),
          ),
        ),
      ];
    },
    after: ({ rows }, { db, args }) => {
      if (rows.length === 0) failIfUnknown(db, stringArg(args, 0));
    },
  },
);

const diffImpactCommandDescriptor = queryCommand(
  {
    id: 'diff-impact',
    command: 'diff-impact',
    group: 'Before and after a change',
    description: 'The symbols the current changes touch, and the files that use them',
    options: [
      option('--base <ref>', 'Commit to compare the working tree with (default HEAD)'),
      option('--full', `Print every file and name, not the first ${FILES} files`),
    ],
    examples: ['scip-query diff-impact', 'scip-query diff-impact --base main'],
  },
  {
    query: ({ db, opts }) => queries.diffImpact(db, { base: stringOptionValue(opts, 'base') }),
    toJson: linesFromOne,
    text: ({ changedSymbols, affectedConsumers, outsideSymbols, summary }, { opts }) => {
      const limit = rowLimit(opts, FILES);
      const names = limit === Infinity ? Infinity : NAMES;
      const files = (entries: readonly FileEntry[]): string[] => [
        ...fileTree(entries.slice(0, limit)),
        ...more(entries.length - limit, 'file'),
      ];
      const changed = groupBy(changedSymbols, ({ file }) => file);
      return sections(
        [
          `${count(summary.totalChangedFiles, 'file')} changed, with ${count(summary.totalChangedSymbols, 'symbol')} that ${count(summary.totalAffectedFiles, 'other file')} ${summary.totalAffectedFiles === 1 ? 'uses' : 'use'}`,
          ...(summary.note ? [summary.note] : []),
        ],
        titled(
          'Changed symbols, with the number of other files that use each',
          files(
            [...changed].map(([file, symbols]) => ({
              file,
              text: fewNames(
                symbols.map(({ shortName, fanIn }) => `${shortName}${fanIn ? ` ${fanIn}` : ''}`),
                names,
              ),
            })),
          ),
        ),
        titled(
          'Changed lines outside every symbol, such as imports and top-level statements',
          fewFiles([...new Set(outsideSymbols.map(({ file }) => file))], limit),
        ),
        titled(
          'Files that use what changed',
          files(affectedConsumers.map(({ file, symbols }) => ({ file, text: fewNames(symbols, names) }))),
        ),
      );
    },
  },
);

const LINK_NAMES = { dependency: ', one depends on the other', declared: ', declared' };

/** Characters of a commit's subject. */
const SUBJECT = 60;

const coChangeCommandDescriptor = queryCommand(
  {
    id: 'co-change',
    command: 'co-change [file]',
    group: 'Before and after a change',
    description: 'Files that commits keep changing together although nothing in the code connects them',
    options: [
      option(
        '--min-together <n>',
        'Commits that must have changed both files (default 4, for one file 2)',
        parsePositiveInteger,
      ),
      option('-n, --limit <n>', 'Pairs to report (default 20)', parsePositiveInteger),
      option('--all', 'Also pairs that a dependency already connects'),
    ],
    examples: ['scip-query co-change', 'scip-query co-change src/runtime/config.ts'],
  },
  {
    query: ({ db, args, opts }) =>
      queries.coChange(db, optionalStringArg(args, 0), {
        minTogether: numberOptionValue(opts, 'minTogether'),
        limit: numberOptionValue(opts, 'limit'),
        includeLinked: booleanOptionValue(opts, 'all'),
      }),
    text: ({ file, commits, pairs, omitted }) => {
      if (commits === null) return ['No git history.'];
      const past = `the last ${count(commits, 'commit')}`;
      if (pairs.length === 0)
        return [
          file === null
            ? `No two files without a connection kept changing together in ${past}.`
            : `Nothing kept changing together with ${file} in ${past} to it.`,
        ];
      return [
        file === null
          ? `Changed together in ${past} although nothing connects them, strongest first`
          : `Changed together with ${file} in ${past} to it, strongest first`,
        ...pairs.map((pair) => pairRow(pair, file)),
        ...(omitted > 0 ? [`  … ${count(omitted, 'more pair')} (--limit)`] : []),
      ];
    },
  },
);

function pairRow(
  { files: [first, second], changes, together, last, link }: queries.CoChange['pairs'][number],
  file: string | null,
): string {
  const names = file === null ? `${first} ↔ ${second}` : first === file ? second : first;
  const all = file === null ? changes.join(' and ') : changes[first === file ? 0 : 1];
  const day = new Date(last.at * 1000).toISOString().slice(0, 10);
  const subject = last.subject.length > SUBJECT ? `${last.subject.slice(0, SUBJECT - 1)}…` : last.subject;
  return `  ${names}  ${together} of ${all} commits${link ? LINK_NAMES[link] : ''}, last ${day} ${subject}`;
}

export const impactCommandDescriptors: CommandDescriptor[] = [
  affectedCommandDescriptor,
  diffImpactCommandDescriptor,
  coChangeCommandDescriptor,
];
