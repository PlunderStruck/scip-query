import { count } from '../../domain/wording.js';
import * as queries from '../../queries/index.js';
import { nameInFile } from '../../domain/scip-symbol.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import {
  option,
  parseNonNegativeInteger,
  parsePositiveInteger,
  withJsonOptions,
} from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  optionalStringArg,
  reportCommand,
  stringArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { sectionedQueryCommand } from '../command-kit/query-command-builders.js';
import { render, type ReportSection } from '../command-kit/render.js';
import {
  failIfUnknown,
  symbolResolutionBefore,
  symbolResolutionEmptyMessage,
  withSymbolResolutionJson,
} from './symbol-resolution.js';

/** Files shown per depth before the listing is cut; `--full` and JSON output keep every row. */
const AFFECTED_FILES_PER_DEPTH = 40;

function printImpactByDepth(rows: ReturnType<typeof queries.affected>['rows'], full: boolean): void {
  const depths = new Map<number, Map<string, string[]>>();
  for (const row of rows) {
    const files = depths.get(row.depth) ?? new Map<string, string[]>();
    depths.set(row.depth, files);
    files.set(row.file, [
      ...(files.get(row.file) ?? []),
      row.symbol === row.file ? row.shortName : nameInFile(row.symbol),
    ]);
  }
  for (const [depth, files] of depths) {
    console.log(`\n  ── Depth ${depth} ──`);
    const listed = [...files].slice(0, full ? undefined : AFFECTED_FILES_PER_DEPTH);
    for (const [file, names] of listed) console.log(`  ${file}  ${names.join(', ')}`);
    const omitted = files.size - listed.length;
    if (omitted > 0) console.log(`  … ${count(omitted, 'more file')} at this depth; use --scope, --full or --json.`);
  }
}

const handleAffected = reportCommand({
  commandName: 'affected',
  query: ({ db, args, opts }) => {
    const maxDepth = numberOptionValue(opts, 'maxDepth');
    const full = booleanOptionValue(opts, 'full');
    if (full && maxDepth !== undefined) throw new Error('Give --full or --max-depth, not both.');
    return queries.affected(db, stringArg(args, 0), {
      maxDepth: full ? Number.MAX_SAFE_INTEGER : maxDepth,
      scope: stringOptionValue(opts, 'scope'),
    });
  },
  emptyMessage: ({ rows }, { db, args }) =>
    rows.length === 0 ? symbolResolutionEmptyMessage(db, stringArg(args, 0), 'Nothing found that uses it.') : undefined,
  toJson: ({ rows, coverage }, { db, args }) => ({
    ...withSymbolResolutionJson(db, stringArg(args, 0), rows, 'affected'),
    coverage,
  }),
  render: ({ rows, coverage }, { db, args, opts }) => {
    symbolResolutionBefore(db, stringArg(args, 0));
    printImpactByDepth(rows, booleanOptionValue(opts, 'full'));
    console.log(
      `\n${count(rows.length, 'symbol')} in ${count(new Set(rows.map(({ file }) => file)).size, 'file')} could notice a change. ${coverage.reasons.join(' ')}`,
    );
  },
  after: ({ rows }, { db, args }) => {
    if (rows.length === 0) failIfUnknown(db, stringArg(args, 0));
  },
});

const handleDiffImpact = reportCommand({
  commandName: 'diff-impact',
  query: ({ db, opts }) => queries.diffImpact(db, { base: stringOptionValue(opts, 'base') }),
  toJson: linesFromOne,
  render: renderDiffImpact,
});

function renderDiffImpact({
  changedSymbols,
  affectedConsumers,
  outsideSymbols,
  summary,
}: ReturnType<typeof queries.diffImpact>): void {
  console.log(`Changed files: ${summary.totalChangedFiles}`);
  console.log(`Changed symbols: ${summary.totalChangedSymbols}`);
  console.log(`Affected consumer files: ${summary.totalAffectedFiles}`);
  if (summary.note) console.log(`Note: ${summary.note}`);
  const partly = [...new Set(outsideSymbols.map(({ file }) => file))];
  if (partly.length > 0)
    console.log(
      `Changed lines that belong to no symbol, such as imports and top-level statements, in ${count(partly.length, 'file')}: ` +
        `${partly.slice(0, 5).join(', ')}${partly.length > 5 ? `, … ${partly.length - 5} more` : ''}`,
    );
  if (changedSymbols.length) {
    console.log('\nChanged symbols:');
    render.list(
      changedSymbols,
      ({ file, shortName, fanIn }) =>
        `  ${file}  ${shortName}  (${fanIn ? `used by ${count(fanIn, 'other file')}` : 'no other file uses it'})`,
    );
  }
  if (affectedConsumers.length) {
    console.log('\nAffected consumer files:');
    render.list(affectedConsumers, ({ file, symbols }) => `  ${file}  ${symbols.join(', ')}`);
  }
}

export const impactCommandDescriptors: CommandDescriptor[] = [
  {
    id: 'affected',
    command: 'affected <symbol>',
    group: 'Before and after a change',
    description: 'Everything that could notice a change to a symbol: its users, their users, and so on',
    options: withJsonOptions([
      option('--max-depth <n>', 'How many steps to follow (default 5)', parseNonNegativeInteger),
      option('--full', 'Follow every step, and print every file'),
      option('-s, --scope <path>', 'Only files whose path contains this'),
    ]),
    examples: ['scip-query affected parseConfig', 'scip-query affected parseConfig --scope src/api'],
    handler: handleAffected,
  },
  {
    id: 'diff-impact',
    command: 'diff-impact',
    group: 'Before and after a change',
    description: 'The symbols the current changes touch, and the files that use them',
    options: withJsonOptions([option('--base <ref>', 'Commit to compare the working tree with (default HEAD)')]),
    examples: ['scip-query diff-impact', 'scip-query diff-impact --base main'],
    handler: handleDiffImpact,
  },
  sectionedQueryCommand(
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
        option('-n, --limit <n>', 'Pairs to report (default 30)', parsePositiveInteger),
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
      sections: coChangeSections,
    },
  ),
];

const LINK_NAMES = { dependency: '  [one depends on the other]', declared: '  [declared]' };

function coChangeSections({ file, commits, pairs, omitted }: queries.CoChange): ReportSection[] {
  if (commits === null) return [{ rows: ['No git history.'] }];
  const rows = pairs.flatMap(({ files: [first, second], changes, together, last, link }) => {
    const names =
      file === null
        ? `${first}  <->  ${second}  (${together} of ${changes[0]} and ${changes[1]} commits)`
        : `${first === file ? second : first}  (${together} of ${changes[first === file ? 0 : 1]} commits)`;
    const day = new Date(last.at * 1000).toISOString().slice(0, 10);
    return [`  ${names}${link ? LINK_NAMES[link] : ''}`, `      last ${day}: ${last.subject}`];
  });
  return [
    {
      title: file === null ? 'CHANGED TOGETHER, BUT NOT CONNECTED' : `CHANGED TOGETHER WITH ${file}`,
      rows:
        rows.length === 0
          ? [`  nothing in ${count(commits, 'commit')}`]
          : omitted > 0
            ? [...rows, `  … ${omitted} more; use --limit`]
            : rows,
    },
    { rows: [`From the last ${count(commits, 'commit')}${file === null ? '' : ' to this file'}, strongest first.`] },
  ];
}
