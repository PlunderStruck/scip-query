import { groupBy } from '../../domain/group-by.js';
import { count, percent } from '../../domain/wording.js';
import { repeatedTokens, type Copy, type CopyGroup } from '../../queries/health/copies.js';
import type { SharedCalls } from '../../queries/health/shared-calls.js';
import {
  compareFunctions,
  nearCopies,
  similarTo,
  type Comparison,
  type Resemblance,
} from '../../queries/health/similar.js';
import { resolveTarget } from '../../symbols/target.js';
import type { ScipDatabase } from '../../storage/db.js';
import { filesAt } from '../../storage/scip-documents.js';
import type { FunctionRow } from '../../storage/function-rows.js';
import { nothingFits, resolveSymbol } from '../../symbols/symbol-lookup.js';
import { nameInFile } from '../../symbols/symbol-parser.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parsePositiveInteger, parseShare } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  optionalStringArg,
  queryCommand,
  rowLimit,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { commonFolder, fewNames, fileTree, more } from './file-tree.js';
import { displayLine, displayPathRange, displayRange, sections } from '../command-kit/render.js';

type SimilarResult =
  | { mode: 'project'; groups: CopyGroup[] }
  | { mode: 'target'; functions: Resemblance[] | null }
  | { mode: 'pair'; comparison: Comparison | null };

function unknownFunctions(db: ScipDatabase, names: readonly string[]): string {
  return names
    .filter((name) => !resolveSymbol(db, name).match)
    .map((name) =>
      resolveTarget(db, name)
        ? `'${name}' is a file. Two functions can be compared with each other.`
        : nothingFits(db, name),
    )
    .join(' ');
}

export const similarCommandDescriptor: CommandDescriptor = queryCommand<SimilarResult>(
  {
    id: 'similar',
    command: 'similar [target] [other]',
    group: 'Clean up',
    description:
      'Near-copies in the project or a folder, what resembles one symbol or the functions of a file, or two functions side by side',
    options: [
      option(
        '--min-similarity <n>',
        'Least share of code in common, 0-1 (default 0.8, or 0.65 with a target)',
        parseShare,
      ),
      option('--include-tests', 'Also tests, fixtures and benchmarks'),
      option('--include-generated', 'Also generated files and copies of other projects'),
      option(
        '-n, --limit <n>',
        'Groups (default 15), or rows per function (default 5, or 3 for a file)',
        parsePositiveInteger,
      ),
      option('--full', 'Print every group and every function'),
    ],
    examples: [
      'scip-query similar',
      'scip-query similar src/payments',
      'scip-query similar src/new-helper.ts',
      'scip-query similar createReader openReader',
    ],
  },
  {
    query: ({ db, args, opts }) => {
      const [target, other] = [optionalStringArg(args, 0), optionalStringArg(args, 1)];
      if (target && other) return { mode: 'pair', comparison: compareFunctions(db, target, other) };
      const options = {
        least: numberOptionValue(opts, 'minSimilarity'),
        includeTests: booleanOptionValue(opts, 'includeTests'),
        includeGenerated: booleanOptionValue(opts, 'includeGenerated'),
      };
      const isPlace = target === undefined || filesAt(db, target).length > 1;
      return isPlace
        ? { mode: 'project', groups: nearCopies(db, { ...options, paths: target ? [target] : [] }) }
        : { mode: 'target', functions: similarTo(db, target, options) };
    },
    toJson: (result) => linesFromOne(similarForJson(result)),
    after: (result) => {
      if ((result.mode === 'pair' && !result.comparison) || (result.mode === 'target' && !result.functions))
        process.exitCode = 1;
    },
    text: (result, { db, args, opts }) => {
      if (result.mode === 'pair')
        return result.comparison ? comparisonRows(result.comparison) : [unknownFunctions(db, args.map(String))];
      if (result.mode === 'project')
        return groupRows(result.groups, rowLimit(opts, 15), booleanOptionValue(opts, 'full'));
      if (!result.functions) return [nothingFits(db, String(args[0]))];
      if (result.functions.length === 0) return [`${args[0]} has no functions long enough to compare.`];
      return resemblanceRows(
        result.functions,
        rowLimit(opts, result.functions.length > 1 ? FEW : 5),
        booleanOptionValue(opts, 'full'),
      );
    },
  },
);

/** Copies listed per group before `--full`. */
const FEW = 3;
/** Functions of a file before `--full`. */
const FUNCTIONS = 15;

/** Where something is, and what to say before and after that. */
interface PlacedRow {
  file: string;
  line: number;
  name: string;
  before?: string;
  after?: string;
}

const placeOf = ({ file, startLine: line, name }: FunctionRow): PlacedRow => ({ file, line, name });

const copyRow = ({ row, alike }: Copy, first?: FunctionRow): PlacedRow => ({
  ...placeOf(row),
  before: `${first && row.body === first.body ? 'same' : percent(alike)} `,
});

/** The first rows below a title that names the folder they are all in, and how many more there are. */
function placedRows(title: string, rows: readonly PlacedRow[], limit: number, noun: string, nouns?: string): string[] {
  const shown = rows.slice(0, limit);
  if (shown.length === 0) return [];
  const folder = commonFolder(shown.map(({ file }) => file));
  return [
    `  ${title}${folder ? ` in ${folder}` : ''}`,
    ...shown.map(
      ({ file, line, name, before = '', after = '' }) =>
        `    ${before}${file.slice(folder.length)}:${displayLine(line)} ${name}${after}`,
    ),
    ...more(rows.length - limit, noun, '    ', nouns),
  ];
}

function groupRows(groups: readonly CopyGroup[], limit: number, full: boolean): string[] {
  if (groups.length === 0) return ['No near-copies found.'];
  return [
    `${count(groups.length, 'group')} of near-copies, by the tokens they repeat`,
    ...groups.slice(0, limit).flatMap((group) => {
      const { first, copies } = group;
      const rows = [placeOf(first), ...copies.map((copy) => copyRow(copy, first))];
      return placedRows(`${repeatedTokens(group)}`, rows, full ? Infinity : FEW + 1, 'copy', 'copies');
    }),
    ...more(groups.length - limit, 'group'),
  ];
}

/** What resembles each function, the longest functions first. */
function resemblanceRows(functions: readonly Resemblance[], limit: number, full: boolean): string[] {
  const found = functions.filter(({ copies, sameCalls }) => copies.length + sameCalls.length > 0);
  const alone = functions.length - found.length;
  if (found.length === 0)
    return [
      `Nothing resembles ${functions.length === 1 ? functions[0]!.name : `these ${functions.length} functions`}.`,
    ];
  const lines = ({ startLine, endLine }: Resemblance): number => endLine - startLine;
  const shown = found.sort((left, right) => lines(right) - lines(left)).slice(0, full ? undefined : FUNCTIONS);
  const rows = ({ name, startLine, endLine, copies, sameCalls }: Resemblance): string[] => [
    `${displayRange(startLine, endLine)} ${name}`,
    ...placedRows(
      'Written much the same way',
      copies.map((copy) => copyRow(copy)),
      limit,
      'function',
    ),
    ...placedRows('Making the same calls', sameCalls.map(sharedCallsRow), limit, 'function'),
  ];
  const files = [...groupBy(shown, ({ file }) => file)].map(([file, own]) => ({ file, rows: own.flatMap(rows) }));
  return sections(
    fileTree(files, ''),
    more(found.length - shown.length, 'function that something resembles', '', 'functions that something resembles'),
    alone > 0 ? [`Nothing resembles the other ${count(alone, 'function')}.`] : [],
  );
}

/** Names of shared calls printed per function. */
const FEW_CALLS = 4;

const sharedCallsRow = ({ caller, shared, others, share }: SharedCalls): PlacedRow => ({
  file: caller.relativePath,
  line: caller.startLine,
  name: nameInFile(caller.symbol),
  before: `${percent(share)} `,
  after: `  (${fewNames(shared.map(nameInFile), FEW_CALLS)}; and ${count(others, 'other call')})`,
});

const LINE_MARKS = { both: ' ', first: '-', second: '+' } as const;

function comparisonRows({ functions, alike, bothCall, lines }: Comparison): string[] {
  const [first, second] = functions;
  const calls = [
    ['Both call', bothCall],
    [`Only ${first.name} calls`, first.alone],
    [`Only ${second.name} calls`, second.alone],
  ] as const;
  return sections(
    [
      `- ${displayPathRange(first.file, first.startLine, first.endLine)} ${first.name}`,
      `+ ${displayPathRange(second.file, second.startLine, second.endLine)} ${second.name}`,
      ...(alike === null ? [] : [`${percent(alike)} the same, not counting how each names its own variables`]),
    ],
    lines.map(({ in: where, text }) => `${LINE_MARKS[where]} ${text}`),
    calls.flatMap(([title, names]) => (names.length > 0 ? [`${title}: ${names.map(nameInFile).join(', ')}`] : [])),
  );
}

function similarForJson(result: SimilarResult): unknown {
  if (result.mode === 'pair') return result.comparison;
  if (result.mode === 'target') return result.functions?.map(resemblanceForJson) ?? null;
  return result.groups.map(({ first, copies }) => ({ first: placeForJson(first), copies: copies.map(copyForJson) }));
}

const placeForJson = ({ file, name, startLine, endLine, tokens }: FunctionRow): object => ({
  file,
  name,
  startLine,
  endLine,
  tokens,
});

const copyForJson = ({ row, alike }: Copy): object => ({ ...placeForJson(row), alike });

const resemblanceForJson = ({ copies, sameCalls, ...place }: Resemblance): object => ({
  ...place,
  copies: copies.map(copyForJson),
  sameCalls: sameCalls.map(({ caller, ...calls }) => ({
    symbol: caller.symbol,
    file: caller.relativePath,
    startLine: caller.startLine,
    endLine: caller.endLine,
    ...calls,
  })),
});
