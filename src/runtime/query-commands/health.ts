import { count } from '../../domain/wording.js';
import { health } from '../../queries/health/health.js';
import { review, type FunctionChange, type ReviewReport } from '../../queries/health/review.js';
import type { CoverageUse } from '../../queries/health/coverage.js';
import { FINDING_RULES, type Finding, type FindingRule } from '../../queries/health/finding.js';
import { COMPLEXITY_LIMITS } from '../../queries/health/findings.js';
import type { LeftOut, SourceSelection } from '../../queries/health/health.js';
import type { SuppressionDecision } from '../../queries/health/suppressions.js';
import { isUnnamed, type FunctionRow } from '../../storage/function-rows.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parsePositiveInteger } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  queryCommand,
  rowLimit,
  stringOptionValue,
  type CommandOptions,
} from '../command-kit/command-execution.js';
import { commonFolder, fewFiles, fewRows, fileTree, more, perFile } from './file-tree.js';
import { sections, titled } from '../command-kit/render.js';

const SELECTION_OPTIONS = [
  option('-s, --scope <path>', 'Only files at or below this path'),
  option('--include-tests', 'Also tests, fixtures and benchmarks'),
  option('--include-generated', 'Also generated files and copies of other projects'),
  option('--coverage <path>', 'The coverage-final.json of a test run, to find complex functions with too few tests'),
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

/** Places printed per finding before `--full`. */
const PLACES = 3;

/** What a finding says below the title of its rule. */
const summaryBelowTitle = ({ rule, summary }: Finding): string =>
  rule === 'broken-dependency' ? summary.replace(/ matches no file$/, '') : summary;

/** Findings with one place, by file, then those with several or none. */
function findingRows(
  findings: readonly Finding[],
  full: boolean,
  say: (finding: Finding) => string = ({ summary }) => summary,
): string[] {
  if (full) return findings.flatMap((finding) => detailedRows(finding, say(finding)));
  return [
    ...fileTree(
      perFile(
        findings.filter(({ sites }) => sites.length === 1),
        ({ sites }) => sites[0]!.file,
        (finding) => `${finding.sites[0]!.line} ${say(finding)}`,
      ),
    ),
    ...findings
      .filter(({ sites }) => sites.length !== 1)
      .flatMap((finding) => [`  ${say(finding)}`, ...placeRows(finding, PLACES)]),
  ];
}

/** A finding with everything that makes it up, and the id that `suppress` takes. */
function detailedRows(finding: Finding, text: string): string[] {
  const { id, sites, details } = finding;
  const [first, ...others] = sites;
  const alone = first !== undefined && others.length === 0;
  // The details of some findings name each place again, with what is there.
  const named = sites.every(({ file, line }, at) => details[at]?.startsWith(`${file}:${line} `));
  const own = alone ? `${first.file}:` : '';
  return [
    `  ${alone ? `${own}${first.line} ` : ''}${text}`,
    ...(alone || named ? [] : placeRows(finding, Infinity)),
    ...details.map((detail) => `    ${own && detail.startsWith(own) ? detail.slice(own.length) : detail}`),
    `    id ${id}`,
  ];
}

function placeRows({ sites }: Finding, limit: number): string[] {
  if (sites.length === 0) return [];
  const folder = commonFolder(sites.slice(0, limit).map(({ file }) => file));
  const places = sites
    .slice(0, limit)
    .map(({ file, line, name }) => `${file.slice(folder.length)}:${line}${name ? ` ${name}` : ''}`);
  return [`    ${folder ? `${folder}: ` : ''}${places.join(', ')}`, ...more(sites.length - limit, 'place', '    ')];
}

/** Findings that somebody accepted are out of the way until `--full` asks for them. */
function openFindings<F extends Finding>(
  findings: readonly F[],
  suppressions: readonly SuppressionDecision[],
  full: boolean,
): F[] {
  const accepted = new Set(suppressions.flatMap(({ id, outcome }) => (outcome === 'accepted' ? [id] : [])));
  if (!full) return findings.filter(({ id }) => !accepted.has(id));
  return findings.map((one) => (accepted.has(one.id) ? { ...one, summary: `(accepted) ${one.summary}` } : one));
}

function suppressionRows(decisions: readonly SuppressionDecision[], full: boolean): string[] {
  const accepted = decisions.filter(({ outcome }) => outcome === 'accepted').length;
  return [
    ...(accepted > 0
      ? [`${count(accepted, 'finding')} accepted in .scipquery/suppressions${full ? '' : ' (--full)'}`]
      : []),
    ...decisions.flatMap(({ id, check, outcome, reasons }) => {
      const what = `The suppression of ${id ?? check ?? 'something without an id'}`;
      if (outcome === 'unmatched') return full ? [`${what} is not needed here. ${reasons.join(' ')}`] : [];
      return outcome === 'accepted' ? [] : [`${what} no longer counts. ${reasons.join(' ')}`];
    }),
  ];
}

const LEFT_OUT: Record<LeftOut, (files: number) => string> = {
  test: (files) => `${count(files, 'test file')} (--include-tests)`,
  generated: (files) => `${count(files, 'generated or vendored file')} (--include-generated)`,
};

const coverageSummary = ({ measuredFunctions, outdated, unmeasured }: CoverageUse): string =>
  [
    `Coverage: ${count(measuredFunctions, 'function')} measured`,
    ...(outdated.length > 0 ? [`${count(outdated.length, 'file')} changed after the tests ran`] : []),
    ...(unmeasured.length > 0 ? [`${count(unmeasured.length, 'file')} not in the report`] : []),
  ].join(', ');

export const healthCommandDescriptor: CommandDescriptor = queryCommand(
  {
    id: 'health',
    command: 'health',
    group: 'Clean up',
    description: 'Broken imports, import circles, architecture violations, complex functions and repeated code',
    options: [
      ...SELECTION_OPTIONS,
      option('-n, --limit <n>', 'Findings per rule (default 5)', parsePositiveInteger),
      option('--full', 'Print every finding and what makes it up'),
      option('--check', 'Exit 1 when a finding follows from the code alone and is not suppressed'),
    ],
    examples: ['scip-query health', 'scip-query health --scope src/queries --full'],
  },
  {
    query: ({ db, opts }) => {
      const report = health(db, selectionFrom(opts));
      if (booleanOptionValue(opts, 'check') && report.blocking.length > 0) process.exitCode = 1;
      return report;
    },
    text: ({ files, functions, leftOut, findings: all, blocking, suppressions, coverage }, { opts }) => {
      const full = booleanOptionValue(opts, 'full');
      const findings = openFindings(all, suppressions, full);
      const limit = rowLimit(opts, 5);
      const skipped = (Object.keys(LEFT_OUT) as LeftOut[]).filter((reason) => leftOut[reason] > 0);
      return sections(
        [
          `${count(files, 'TypeScript and JavaScript file')}, ${count(functions, 'function')}` +
            (skipped.length > 0
              ? `, without ${skipped.map((reason) => LEFT_OUT[reason](leftOut[reason])).join(' and ')}`
              : ''),
          ...(coverage ? [coverageSummary(coverage)] : []),
          ...(findings.length === 0 ? ['No findings.'] : []),
        ],
        ...FINDING_RULES.map((rule) => {
          const group = findings.filter((finding) => finding.rule === rule);
          const omitted = group.length > limit ? `, the worst ${limit}` : '';
          return titled(
            `${RULE_TITLES[rule]}: ${group.length}${omitted}`,
            findingRows(group.slice(0, limit), full, summaryBelowTitle),
          );
        }),
        [
          ...suppressionRows(suppressions, full),
          ...(blocking.length > 0 && booleanOptionValue(opts, 'check')
            ? [`--check fails on ${blocking.length} of these.`]
            : []),
        ],
      );
    },
  },
);

const CHANGE_TITLES = { new: 'New findings', worse: 'Worse than before', fixed: 'Fixed' } as const;

export const reviewCommandDescriptor: CommandDescriptor = queryCommand(
  {
    id: 'review',
    command: 'review',
    group: 'Before and after a change',
    description: 'What the current changes did to functions, findings and imports, compared with a Git commit',
    options: [
      option('--base <ref>', 'Commit to compare the working tree with (default HEAD)'),
      ...SELECTION_OPTIONS,
      option('-n, --limit <n>', 'Rows per list (default 20)', parsePositiveInteger),
      option('--full', 'Print every row, what makes up each finding, and findings the change did not cause'),
      option('--check', 'Exit 1 when a new or worse finding follows from the code alone and is not suppressed'),
    ],
    examples: ['scip-query review', 'scip-query review --base main'],
  },
  {
    query: ({ db, opts }) => {
      const report = review(db, { ...selectionFrom(opts), base: stringOptionValue(opts, 'base') });
      if (booleanOptionValue(opts, 'check') && report.blocking.length > 0) process.exitCode = 1;
      return report;
    },
    toJson: ({ functions, ...report }) => ({ ...report, functions: functions.map(functionChangeForJson) }),
    text: (report, { opts }) => {
      const full = booleanOptionValue(opts, 'full');
      const limit = rowLimit(opts, 20);
      const findings = openFindings(report.findings, report.suppressions, full);
      const same = findings.filter(({ change }) => change === 'same');
      const labelled = ({ rule, summary }: Finding): string => `[${rule}] ${summary}`;
      return sections(
        [...changeSummary(report), ...(report.coverage ? [coverageSummary(report.coverage)] : [])],
        ...(['new', 'worse', 'fixed'] as const).map((change) => {
          const group = findings.filter((finding) => finding.change === change);
          return titled(`${CHANGE_TITLES[change]}: ${group.length}`, [
            ...findingRows(group.slice(0, limit), full, labelled),
            ...more(group.length - limit, 'finding'),
          ]);
        }),
        full ? titled(`There before as well, in changed code: ${same.length}`, findingRows(same, full, labelled)) : [],
        ...functionChangeSections(report.functions, limit),
        titled(
          `Unchanged files that import changed ones: ${report.importers.length}`,
          fewFiles(report.importers, full ? Infinity : undefined),
        ),
        [
          ...suppressionRows(report.suppressions, full),
          ...(same.length > 0 && !full
            ? [`${count(same.length, 'finding')} in changed code not caused by the change (--full)`]
            : []),
          ...(report.blocking.length > 0 && booleanOptionValue(opts, 'check')
            ? [`--check fails on ${report.blocking.length} of the new and worse findings.`]
            : []),
        ],
      );
    },
  },
);

function changeSummary({ base, files, otherFiles, functions }: ReviewReport): string[] {
  const changes = (['added', 'changed', 'moved', 'removed'] as const).flatMap((change) => {
    const amount = functions.filter((one) => one.change === change).length;
    return amount > 0 ? `${amount} ${change}` : [];
  });
  return [
    `Compared with ${base.slice(0, 12)}: ${count(files.length, 'TypeScript and JavaScript file')} and ${count(otherFiles.length, 'other file')} changed; functions: ${changes.join(', ') || 'none'}`,
  ];
}

/** Functions whose complexity changed, the largest increase first, and the names of the others. */
function functionChangeSections(functions: readonly FunctionChange[], limit: number): string[][] {
  const named = functions.filter(({ after, before }) => !isUnnamed((after ?? before)!));
  const [grown, same] = [named.filter((one) => growth(one) !== 0), named.filter((one) => growth(one) === 0)];
  const ordered = [...grown].sort((left, right) => growth(right) - growth(left));
  return [
    titled('Functions by the change of their cyclomatic and cognitive complexity', [
      ...ordered.slice(0, limit).map((one) => `  ${functionChangeRow(one)}`),
      ...more(ordered.length - limit, 'function'),
    ]),
    titled(
      'Other changed functions',
      fewRows(
        same,
        limit,
        'function',
        ({ before, after }) => (after ?? before)!.file,
        ({ change, before, after }) => {
          const { startLine, name } = (after ?? before)!;
          return `${startLine + 1} ${name}${change === 'changed' ? '' : ` (${change})`}`;
        },
      ),
    ),
  ];
}

const growth = ({ before, after }: FunctionChange): number =>
  (after ? after.cyclomatic + after.cognitive : 0) - (before ? before.cyclomatic + before.cognitive : 0);

function functionChangeRow({ change, before, after }: FunctionChange): string {
  const row = (after ?? before)!;
  const measures = (one: FunctionRow | undefined): string => (one ? `${one.cyclomatic}/${one.cognitive}` : '');
  const from = change === 'moved' ? ` from ${before!.file}:${before!.startLine + 1} ${before!.name}` : '';
  const amount = before && after ? `${measures(before)} → ${measures(after)}` : `${change} ${measures(row)}`;
  return `${row.file}:${row.startLine + 1} ${row.name}${from}  ${amount}`;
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
