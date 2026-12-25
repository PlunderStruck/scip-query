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
import { fewNames, more } from './file-tree.js';
import { displayPathRange, sections, titled } from '../command-kit/render.js';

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
      option('-n, --limit <n>', 'Groups (default 20), or rows per function (default 5)', parsePositiveInteger),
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
        return groupRows(result.groups, rowLimit(opts, 20), booleanOptionValue(opts, 'full'));
      if (!result.functions) return [nothingFits(db, String(args[0]))];
      if (result.functions.length === 0) return [`${args[0]} has no functions long enough to compare.`];
      return resemblanceRows(result.functions, rowLimit(opts, 5));
    },
  },
);

const placeOf = ({ file, startLine, name }: FunctionRow): string => `${file}:${startLine + 1} ${name}`;

/** Functions listed per group before `--full`. */
const FEW = 5;

function groupRows(groups: readonly CopyGroup[], limit: number, full: boolean): string[] {
  if (groups.length === 0) return ['No near-copies found.'];
  return [
    `${count(groups.length, 'group')} of near-copies, by the tokens they repeat`,
    ...groups.slice(0, limit).flatMap((group) => {
      const { first, copies } = group;
      const shown = full ? copies : copies.slice(0, FEW);
      return [
        `  ${repeatedTokens(group)}  ${placeOf(first)}`,
        ...shown.map((copy) => `    ${copyRow(copy, first)}`),
        ...more(copies.length - shown.length, 'copy', '    ', 'copies'),
      ];
    }),
    ...more(groups.length - limit, 'group'),
  ];
}

const copyRow = ({ row, alike }: Copy, first?: FunctionRow): string =>
  `${first && row.body === first.body ? 'same' : percent(alike)} ${placeOf(row)}`;

function resemblanceRows(functions: readonly Resemblance[], limit: number): string[] {
  const found = functions.filter(({ copies, sameCalls }) => copies.length + sameCalls.length > 0);
  const alone = functions.length - found.length;
  if (found.length === 0)
    return [
      `Nothing resembles ${functions.length === 1 ? functions[0]!.name : `these ${functions.length} functions`}.`,
    ];
  return sections(
    ...found.map(({ name, file, startLine, endLine, copies, sameCalls }) => [
      `${displayPathRange(file, startLine, endLine)} ${name}`,
      ...titled('  Written much the same way', [
        ...copies.slice(0, limit).map((copy) => `    ${copyRow(copy)}`),
        ...more(copies.length - limit, 'function', '    '),
      ]),
      ...titled('  Making the same calls', [
        ...sameCalls.slice(0, limit).map((caller) => `    ${sharedCallsRow(caller)}`),
        ...more(sameCalls.length - limit, 'function', '    '),
      ]),
    ]),
    alone > 0 ? [`Nothing resembles the other ${count(alone, 'function')}.`] : [],
  );
}

/** Names of shared calls printed per function. */
const FEW_CALLS = 6;

function sharedCallsRow({ caller, shared, others, share }: SharedCalls): string {
  const names = fewNames(shared.map(nameInFile), FEW_CALLS);
  return `${percent(share)} ${caller.relativePath}:${caller.startLine + 1} ${nameInFile(caller.symbol)}  (${names}; and ${count(others, 'other call')})`;
}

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
