import { health } from '../../queries/health/health.js';
import { review, type FunctionChange, type ReviewReport } from '../../queries/health/review.js';
import { FINDING_RULES, type Finding, type FindingRule } from '../../queries/health/finding.js';
import { COMPLEXITY_LIMITS, count } from '../../queries/health/findings.js';
import type { LeftOut, SourceSelection } from '../../queries/health/health.js';
import type { SuppressionDecision } from '../../queries/health/suppressions.js';
import { isUnnamed, type FunctionRow } from '../../storage/function-rows.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import {
  agentContract,
  doc,
  fieldClaimFamily,
  fixedClaimFamily,
  mixedClaimContract,
  option,
  parsePositiveInteger,
  withJsonOption,
} from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  definedLimitOption,
  reportCommand,
  stringOptionValue,
  type CommandOptions,
} from '../command-kit/command-execution.js';

const SELECTION_OPTIONS = [
  option('-s, --scope <path>', 'Only files at or below this path'),
  option('--include-tests', 'Also tests, fixtures and benchmarks'),
  option('--include-generated', 'Also generated files and copies of other projects'),
  option('--coverage <path>', 'Test coverage that scripts/record-review-coverage.mjs recorded, to rate untested code'),
];

function selectionFrom(opts: CommandOptions): SourceSelection & { coverage?: string } {
  return {
    scope: stringOptionValue(opts, 'scope'),
    includeTests: booleanOptionValue(opts, 'includeTests'),
    includeGenerated: booleanOptionValue(opts, 'includeGenerated'),
    coverage: stringOptionValue(opts, 'coverage'),
  };
}

const RULE_TITLES: Record<FindingRule, string> = {
  'broken-dependency': 'Imports that match no file',
  architecture: 'Architecture rules broken',
  'dependency-cycle': 'Files that import each other in a circle',
  complexity: `Functions over the limits (cyclomatic ${COMPLEXITY_LIMITS.cyclomatic}, cognitive ${COMPLEXITY_LIMITS.cognitive})`,
  crap: 'Complex functions with too few tests',
  unfinished: 'Functions still to be written',
  duplication: 'Functions repeated elsewhere',
};

/** Places and details printed per finding before `--full`. */
const FEW = 3;

function printFinding(finding: Finding, full: boolean, label = ''): void {
  const { summary, sites, details } = finding;
  const [first] = sites;
  if (sites.length === 1) console.log(`  ${first!.file}:${first!.line}  ${label}${summary}`);
  else {
    console.log(`  ${label}${summary}`);
    // Details of a finding with several places name the places themselves.
    if (details.length === 0 || !full)
      printSome(
        sites.map(({ file, line, name }) => `${file}:${line}${name ? ` ${name}` : ''}`),
        full,
      );
  }
  if (full) printSome(details, full);
}

function printSome(rows: readonly string[], full: boolean): void {
  const shown = full ? rows : rows.slice(0, FEW);
  for (const row of shown) console.log(`    ${row}`);
  if (rows.length > shown.length) console.log(`    … ${rows.length - shown.length} more`);
}

function printSuppressions(decisions: readonly SuppressionDecision[], full: boolean): void {
  const accepted = decisions.filter(({ outcome }) => outcome === 'accepted').length;
  if (accepted > 0) console.log(`\n${count(accepted, 'finding')} accepted by a recorded suppression.`);
  const doubtful = decisions.filter(({ outcome }) => outcome !== 'accepted' && (full || outcome !== 'unmatched'));
  for (const { id, check, outcome, reasons } of doubtful)
    console.log(`Suppression ${id ?? check ?? 'without id'} is ${outcome}: ${reasons.join(' ')}`);
}

const LEFT_OUT: Record<LeftOut, (files: number) => string> = {
  test: (files) => `${count(files, 'test file')} (--include-tests)`,
  generated: (files) => `${count(files, 'generated or vendored file')} (--include-generated)`,
};

const handleHealth = reportCommand({
  commandName: 'health',
  query: ({ db, opts }) => {
    const report = health(db, selectionFrom(opts));
    if (booleanOptionValue(opts, 'check') && report.blocking.length > 0) process.exitCode = 1;
    return report;
  },
  render: ({ files, functions, leftOut, findings, blocking, suppressions }, { opts }) => {
    const full = booleanOptionValue(opts, 'full');
    const limit = definedLimitOption(opts, 'limit', 5);
    console.log(`${count(files, 'TypeScript and JavaScript file')}, ${count(functions, 'function')}`);
    const skipped = (Object.keys(LEFT_OUT) as LeftOut[]).filter((reason) => leftOut[reason] > 0);
    if (skipped.length > 0)
      console.log(`Left out: ${skipped.map((reason) => LEFT_OUT[reason](leftOut[reason])).join(', ')}`);
    if (findings.length === 0) console.log('\nNo findings.');
    for (const rule of FINDING_RULES) {
      const group = findings.filter((finding) => finding.rule === rule);
      if (group.length === 0) continue;
      const shown = group.slice(0, limit);
      console.log(
        `\n${RULE_TITLES[rule]}: ${group.length}${shown.length < group.length ? `, worst ${shown.length} shown` : ''}`,
      );
      for (const finding of shown) printFinding(finding, full);
    }
    printSuppressions(suppressions, full);
    if (blocking.length > 0) console.log(`\n--check fails on ${blocking.length} of these.`);
  },
});

const CHANGE_TITLES = { new: 'New findings', worse: 'Worse than before', fixed: 'Fixed' } as const;

const handleReview = reportCommand({
  commandName: 'review',
  query: ({ db, opts }) => {
    const report = review(db, { ...selectionFrom(opts), base: stringOptionValue(opts, 'base') });
    if (booleanOptionValue(opts, 'check') && report.blocking.length > 0) process.exitCode = 1;
    return report;
  },
  toJson: ({ functions, ...report }) => ({ ...report, functions: functions.map(functionChangeForJson) }),
  render: (report, { opts }) => {
    const full = booleanOptionValue(opts, 'full');
    const limit = definedLimitOption(opts, 'limit', 20);
    console.log(changeSummary(report));
    for (const change of ['new', 'worse', 'fixed'] as const) {
      const group = report.findings.filter((finding) => finding.change === change);
      if (group.length === 0) continue;
      console.log(`\n${CHANGE_TITLES[change]}: ${group.length}`);
      for (const finding of group.slice(0, limit)) printFinding(finding, full, `[${finding.rule}] `);
      printOmitted(group.length - limit);
    }
    const same = report.findings.filter(({ change }) => change === 'same');
    if (full && same.length > 0) {
      console.log(`\nThere before as well, in changed code: ${same.length}`);
      for (const finding of same) printFinding(finding, full, `[${finding.rule}] `);
    }
    printFunctionChanges(report.functions, limit);
    if (report.importers.length > 0) {
      console.log(`\nUnchanged files that import changed ones: ${report.importers.length}`);
      for (const file of report.importers.slice(0, limit)) console.log(`  ${file}`);
      printOmitted(report.importers.length - limit);
    }
    printSuppressions(report.suppressions, full);
    if (same.length > 0 && !full)
      console.log(`\n${count(same.length, 'finding')} in changed code not caused by the change; --full lists them.`);
    if (report.blocking.length > 0)
      console.log(`\n--check fails on ${report.blocking.length} of the new and worse findings.`);
  },
});

function printOmitted(rows: number): void {
  if (rows > 0) console.log(`  … ${rows} more; use --full or --limit`);
}

function changeSummary({ base, files, otherFiles, functions }: ReviewReport): string {
  const changes = (['added', 'changed', 'moved', 'removed'] as const).flatMap((change) => {
    const amount = functions.filter((one) => one.change === change).length;
    return amount > 0 ? `${amount} ${change}` : [];
  });
  return [
    `Compared with ${base.slice(0, 12)}: ${count(files.length, 'TypeScript and JavaScript file')} changed, ${count(otherFiles.length, 'other file')}`,
    `Functions: ${changes.join(', ') || 'none changed'}`,
  ].join('\n');
}

function printFunctionChanges(functions: readonly FunctionChange[], limit: number): void {
  const named = functions.filter(({ after, before }) => !isUnnamed((after ?? before)!));
  if (named.length === 0) return;
  console.log('\nChanged functions, largest increase in complexity first');
  const ordered = [...named].sort((left, right) => growth(right) - growth(left));
  for (const change of ordered.slice(0, limit)) console.log(`  ${functionChangeRow(change)}`);
  printOmitted(ordered.length - limit);
}

const growth = ({ before, after }: FunctionChange): number =>
  (after ? after.cyclomatic + after.cognitive : 0) - (before ? before.cyclomatic + before.cognitive : 0);

function functionChangeRow({ change, before, after }: FunctionChange): string {
  const row = (after ?? before)!;
  const measure = (name: 'cyclomatic' | 'cognitive'): string =>
    before && after && before[name] !== after[name]
      ? `${name} ${before[name]} → ${after[name]}`
      : `${name} ${row[name]}`;
  const from = change === 'moved' ? ` from ${before!.file}:${before!.startLine + 1} ${before!.name}` : '';
  return `${change.padEnd(7)}  ${row.file}:${row.startLine + 1} ${row.name}${from}  ${measure('cyclomatic')}, ${measure('cognitive')}`;
}

const functionChangeForJson = ({ change, before, after }: FunctionChange): object => ({
  change,
  ...(before ? { before: functionForJson(before) } : {}),
  ...(after ? { after: functionForJson(after) } : {}),
});

const functionForJson = ({ file, name, startLine, endLine, cyclomatic, cognitive, tokens }: FunctionRow): object => ({
  file,
  name,
  line: startLine + 1,
  endLine: endLine + 1,
  cyclomatic,
  cognitive,
  tokens,
});

const FINDING_CLAIMS = fieldClaimFamily('findings', 'findings[]', 'evidence', {
  derived: 'compiler-graph',
  candidate: 'heuristic',
});

export const reviewCommandDescriptor: CommandDescriptor = {
  id: 'review',
  command: 'review',
  description: 'What the current changes did to functions, findings and imports, compared with a Git commit',
  agent: agentContract(
    'Did my change add or worsen complexity, duplication, broken imports, import circles or architecture violations?',
    'new, worse and fixed findings, every changed function with its complexity before and after, and files that import changed ones',
    [],
    'complete',
    'diff',
  ),
  options: withJsonOption([
    option('--base <ref>', 'Commit to compare the working tree with (default HEAD)'),
    ...SELECTION_OPTIONS,
    option('-n, --limit <n>', 'Rows per list (default 20)', parsePositiveInteger),
    option('--full', 'Print every row, what makes up each finding, and findings the change did not cause'),
    option('--check', 'Exit 1 when a new or worse finding follows from the code alone and is not suppressed'),
  ]),
  claims: mixedClaimContract(
    ['index-generation', 'live-workspace'],
    [
      FINDING_CLAIMS,
      fixedClaimFamily('changed-functions', 'functions[]', 'compiler-graph'),
      fixedClaimFamily('importers', 'importers[]', 'compiler-graph'),
    ],
  ),
  renderShape: 'custom',
  docs: doc('Health', ['scip-query review', 'scip-query review --base main']),
  handler: handleReview,
};

export const healthCommandDescriptor: CommandDescriptor = {
  id: 'health',
  command: 'health',
  description: 'Broken imports, import circles, architecture violations, complex functions and repeated code',
  agent: agentContract(
    'What in this TypeScript or JavaScript project is broken, hard to follow or repeated?',
    'findings by rule, worst first, with file and line',
    [],
    'complete',
    'repository',
  ),
  options: withJsonOption([
    ...SELECTION_OPTIONS,
    option('-n, --limit <n>', 'Findings per rule (default 5)', parsePositiveInteger),
    option('--full', 'Print every finding and what makes it up'),
    option('--check', 'Exit 1 when a finding follows from the code alone and is not suppressed'),
  ]),
  claims: mixedClaimContract(['index-generation', 'live-workspace'], [FINDING_CLAIMS]),
  renderShape: 'custom',
  docs: doc('Health', ['scip-query health', 'scip-query health --scope src/queries --full']),
  handler: handleHealth,
};
