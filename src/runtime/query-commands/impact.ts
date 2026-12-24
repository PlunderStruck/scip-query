import * as queries from '../../queries/index.js';
import { nameInFile } from '../../domain/scip-symbol.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import {
  agentContract,
  doc,
  fixedClaimFamily,
  mixedClaimContract,
  option,
  parseInteger,
  withJsonOption,
} from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  dbCommand,
  definedNumberOption,
  numberOptionValue,
  optionalStringArg,
  printJsonEnvelope,
  reportCommand,
  stringArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { sectionedQueryCommand } from '../command-kit/query-command-builders.js';
import { render, type ReportSection } from '../render.js';
import { symbolResolutionBefore, symbolResolutionEmptyMessage, withSymbolResolutionJson } from './symbol-resolution.js';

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
    if (omitted > 0) console.log(`  … ${omitted} more file(s) at this depth; use --scope, --full or --json.`);
  }
}

const handleAffected = dbCommand(({ db, args, opts }) => {
  const query = stringArg(args, 0);
  const full = booleanOptionValue(opts, 'full');
  const maxDepth = numberOptionValue(opts, 'maxDepth');
  if (full && maxDepth !== undefined) {
    throw new Error(
      '--full cannot be combined with --max-depth. Use --full for complete traversal or --max-depth N for a bounded traversal.',
    );
  }
  const result = queries.affected(db, query, {
    maxDepth: full ? Number.MAX_SAFE_INTEGER : maxDepth,
    scope: stringOptionValue(opts, 'scope'),
  });
  const results = result.rows;
  if (booleanOptionValue(opts, 'json')) {
    printJsonEnvelope('affected', args, opts, {
      ...withSymbolResolutionJson(db, query, results, 'affected'),
      coverage: result.coverage,
    });
    return;
  }
  if (results.length === 0) {
    return render.empty(
      symbolResolutionEmptyMessage(
        db,
        query,
        'No possible impacts found in the bounded reverse caller/reference closure.',
      ),
    );
  }
  symbolResolutionBefore(db, query);
  printImpactByDepth(results, full);
  console.log(
    `\n${results.length} possible-impact symbol(s) across ${new Set(results.map((r) => r.file)).size} files; reachability does not prove breakage.`,
  );
  console.log(`  coverage: ${result.coverage.status} — ${result.coverage.reasons.join(' ')}`);
});

const handleDiffImpact = reportCommand({
  commandName: 'diff-impact',
  query: ({ db, opts }) => queries.diffImpact(db, { base: stringOptionValue(opts, 'base') }),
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
      `Changed lines that belong to no symbol, such as imports and top-level statements, in ${partly.length} file(s): ` +
        `${partly.slice(0, 5).join(', ')}${partly.length > 5 ? `, … ${partly.length - 5} more` : ''}`,
    );
  if (changedSymbols.length) {
    console.log('\nChanged symbols:');
    render.list(changedSymbols, ({ file, shortName, fanIn }) => `  ${file}  ${shortName}  (used by ${fanIn} file(s))`);
  }
  if (affectedConsumers.length) {
    console.log('\nAffected consumer files:');
    render.list(affectedConsumers, ({ file, symbols }) => `  ${file}  ${symbols.join(', ')}`);
  }
}

export const impactQueryCommandDescriptors: CommandDescriptor[] = [
  {
    id: 'diff-impact',
    command: 'diff-impact',
    agent: agentContract(
      'Which symbols changed in this diff and which downstream consumers are affected?',
      'changed symbols, downstream consumer identities, and impact paths',
      [],
      'bounded',
      'diff',
    ),
    description: 'Map changed symbols and downstream consumers from the current git diff',
    options: withJsonOption([option('--base <ref>', 'Git ref to diff against (default: HEAD)')]),
    claims: mixedClaimContract(
      ['index-generation', 'live-workspace'],
      [
        fixedClaimFamily('changed-files', 'changedFiles[]', 'repository-source'),
        fixedClaimFamily('changed-symbols', 'changedSymbols[]', 'compiler-graph'),
        fixedClaimFamily('downstream-consumers', 'affectedConsumers[]', 'compiler-graph'),
      ],
    ),
    renderShape: 'custom',
    docs: doc('Impact'),
    handler: handleDiffImpact,
  },
  {
    id: 'affected',
    command: 'affected <symbol>',
    description: 'Conservative reverse caller/reference closure of symbols that may be impacted by a change',
    agent: agentContract(
      'Which downstream symbols are statically reachable as possible change impacts?',
      'possible-impact symbol identities, files, and traversal depths; not predicted failures',
      ['symbol'],
      'bounded',
    ),
    options: withJsonOption([
      option('--full', 'Traverse without the default depth and per-frontier caller caps'),
      option('--max-depth <n>', 'Maximum traversal depth (default: 5)', parseInteger),
      option('-s, --scope <path>', 'Limit to files matching path'),
    ]),
    renderShape: 'custom',
    docs: doc('Impact'),
    handler: handleAffected,
  },
  sectionedQueryCommand({
    id: 'co-change',
    command: 'co-change [file]',
    description: 'Files that commits keep changing together although nothing in the code connects them',
    agent: agentContract(
      'Which files must be changed together although neither depends on the other?',
      'file pairs with the number of shared commits, the changes to each file, and the last shared commit',
      ['file'],
      'bounded',
      'repository',
    ),
    options: [
      option(
        '--min-together <n>',
        'Commits that must have changed both files (default: 4, for one file 2)',
        parseInteger,
      ),
      option('-n, --limit <n>', 'Maximum pairs to report', parseInteger, 30),
      option('--all', 'Include pairs that a dependency already connects'),
    ],
    claims: mixedClaimContract(
      ['index-generation', 'live-workspace'],
      [
        fixedClaimFamily('historical-pairs', 'pairs[]', 'change-history'),
        fixedClaimFamily('known-links', 'pairs[].link', 'compiler-graph'),
      ],
    ),
    docs: doc('Impact', ['scip-query co-change', 'scip-query co-change src/runtime/config.ts']),
    query: ({ db, args, opts }) =>
      queries.coChange(db, optionalStringArg(args, 0), {
        minTogether: numberOptionValue(opts, 'minTogether'),
        limit: definedNumberOption(opts, 'limit', 30),
        includeLinked: booleanOptionValue(opts, 'all'),
      }),
    sections: coChangeSections,
  }),
];

const LINK_NAMES = { dependency: '  [one depends on the other]', declared: '  [declared]' };

function coChangeSections({ file, commits, pairs }: queries.CoChange): ReportSection[] {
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
      rows: rows.length > 0 ? rows : [`  nothing in ${commits} commit(s)`],
    },
    { rows: [`From the last ${commits} commit(s)${file === null ? '' : ' to this file'}, strongest first.`] },
  ];
}
