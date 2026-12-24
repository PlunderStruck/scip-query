import { repeatedTokens, type Copy, type CopyGroup } from '../../queries/health/copies.js';
import { count, percent } from '../../queries/health/findings.js';
import type { SharedCalls } from '../../queries/health/shared-calls.js';
import {
  compareFunctions,
  nearCopies,
  similarTo,
  type Comparison,
  type Resemblance,
} from '../../queries/health/similar.js';
import { resolveTarget } from '../../queries/internal/file-resolution.js';
import type { ScipDatabase } from '../../storage/db.js';
import type { FunctionRow } from '../../storage/function-rows.js';
import { nothingFits, resolveSymbol } from '../../symbols/symbol-lookup.js';
import { nameInFile } from '../../symbols/symbol-parser.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parsePositiveInteger, parseShare, withJsonOptions } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  optionalStringArg,
  reportCommand,
  rowLimit,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayPathRange } from '../render.js';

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

const handleSimilar = reportCommand<SimilarResult>({
  commandName: 'similar',
  query: ({ db, args, opts }) => {
    const [target, other] = [optionalStringArg(args, 0), optionalStringArg(args, 1)];
    if (target && other) return { mode: 'pair', comparison: compareFunctions(db, target, other) };
    const options = {
      least: numberOptionValue(opts, 'minSimilarity'),
      scope: stringOptionValue(opts, 'scope'),
      includeTests: booleanOptionValue(opts, 'includeTests'),
      includeGenerated: booleanOptionValue(opts, 'includeGenerated'),
    };
    return target
      ? { mode: 'target', functions: similarTo(db, target, options) }
      : { mode: 'project', groups: nearCopies(db, options) };
  },
  emptyMessage: (result, { db, args }) => {
    if (result.mode === 'pair') return result.comparison ? undefined : unknownFunctions(db, args.map(String));
    if (result.mode === 'project') return result.groups.length === 0 ? 'No near-copies found.' : undefined;
    if (!result.functions) return nothingFits(db, String(args[0]));
    return result.functions.length === 0 ? `${args[0]} has no functions long enough to compare.` : undefined;
  },
  toJson: (result) => linesFromOne(similarForJson(result)),
  after: (result) => {
    if ((result.mode === 'pair' && !result.comparison) || (result.mode === 'target' && !result.functions))
      process.exitCode = 1;
  },
  render: (result, { opts }) => {
    const full = booleanOptionValue(opts, 'full');
    if (result.mode === 'pair') return printComparison(result.comparison!);
    if (result.mode === 'target') return printResemblances(result.functions!, rowLimit(opts, 5));
    printGroups(result.groups, rowLimit(opts, 20), full);
  },
});

const placeOf = ({ file, startLine, name }: FunctionRow): string => `${file}:${startLine + 1} ${name}`;

/** Functions listed per group before `--full`. */
const FEW = 5;

function printGroups(groups: readonly CopyGroup[], limit: number, full: boolean): void {
  const shown = groups.slice(0, limit);
  console.log(
    `${count(groups.length, 'group')} of near-copies${shown.length < groups.length ? `, the ${shown.length} that repeat most code shown` : ''}`,
  );
  for (const group of shown) {
    const { first, copies } = group;
    console.log(`\n${copies.length + 1} functions, about ${repeatedTokens(group)} repeated tokens`);
    console.log(`        ${placeOf(first)}`);
    for (const copy of full ? copies : copies.slice(0, FEW)) console.log(`  ${copyRow(copy, first)}`);
    if (!full && copies.length > FEW) console.log(`        … ${copies.length - FEW} more`);
  }
}

const copyRow = ({ row, alike }: Copy, first?: FunctionRow): string =>
  `${(first && row.body === first.body ? 'same' : percent(alike)).padStart(4)}  ${placeOf(row)}`;

function printResemblances(functions: readonly Resemblance[], limit: number): void {
  const found = functions.filter(({ copies, sameCalls }) => copies.length + sameCalls.length > 0);
  for (const { name, file, startLine, endLine, copies, sameCalls } of found) {
    console.log(`${displayPathRange(file, startLine, endLine)} ${name}`);
    if (copies.length > 0) console.log('  Written much the same way:');
    for (const copy of copies.slice(0, limit)) console.log(`    ${copyRow(copy)}`);
    if (copies.length > limit) console.log(`          … ${copies.length - limit} more`);
    if (sameCalls.length > 0) console.log('  Making the same calls:');
    for (const caller of sameCalls.slice(0, limit)) console.log(`    ${sharedCallsRow(caller)}`);
    if (sameCalls.length > limit) console.log(`          … ${sameCalls.length - limit} more`);
    console.log('');
  }
  const alone = functions.length - found.length;
  if (found.length === 0)
    console.log(
      `Nothing resembles ${functions.length === 1 ? functions[0]!.name : `these ${functions.length} functions`}.`,
    );
  else if (alone > 0) console.log(`Nothing resembles the other ${count(alone, 'function')}.`);
}

/** Names of shared calls printed per function. */
const FEW_CALLS = 6;

function sharedCallsRow({ caller, shared, others, share }: SharedCalls): string {
  const names = shared.slice(0, FEW_CALLS).map(nameInFile).join(', ');
  const more = shared.length > FEW_CALLS ? ` and ${shared.length - FEW_CALLS} more` : '';
  return (
    `${percent(share).padStart(4)}  ${caller.relativePath}:${caller.startLine + 1} ${nameInFile(caller.symbol)}` +
    `  (${names}${more}; and ${count(others, 'other call')})`
  );
}

const LINE_MARKS = { both: ' ', first: '-', second: '+' } as const;

function printComparison({ functions, alike, bothCall, lines }: Comparison): void {
  const [first, second] = functions;
  console.log(`- ${displayPathRange(first.file, first.startLine, first.endLine)} ${first.name}`);
  console.log(`+ ${displayPathRange(second.file, second.startLine, second.endLine)} ${second.name}`);
  if (alike !== null) console.log(`${percent(alike)} the same, not counting how each names its own variables`);
  console.log('');
  for (const { in: where, text } of lines) console.log(`${LINE_MARKS[where]} ${text}`);
  console.log('');
  for (const [title, calls] of [
    ['Both call', bothCall],
    [`Only ${first.name} calls`, first.alone],
    [`Only ${second.name} calls`, second.alone],
  ] as const)
    if (calls.length > 0) console.log(`${title}: ${calls.map(nameInFile).join(', ')}`);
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

export const similarCommandDescriptor: CommandDescriptor = {
  id: 'similar',
  command: 'similar [target] [other]',
  group: 'Clean up',
  description:
    'Near-copies in the project, what resembles one symbol or the functions of one file, or two functions side by side',
  options: withJsonOptions([
    option(
      '--min-similarity <n>',
      'Least share of code in common, 0-1 (default 0.8, or 0.65 with a target)',
      parseShare,
    ),
    option('-s, --scope <path>', 'Only files at or below this path; without a target, groups with a function there'),
    option('--include-tests', 'Also tests, fixtures and benchmarks'),
    option('--include-generated', 'Also generated files and copies of other projects'),
    option('-n, --limit <n>', 'Groups (default 20), or rows per function (default 5)', parsePositiveInteger),
    option('--full', 'Print every group and every function'),
  ]),
  examples: [
    'scip-query similar',
    'scip-query similar src/new-helper.ts',
    'scip-query similar createReader openReader',
  ],
  handler: handleSimilar,
};
