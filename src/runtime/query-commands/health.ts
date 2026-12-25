import { groupBy } from '../../domain/group-by.js';
import { count } from '../../domain/wording.js';
import { health, type HealthReport } from '../../queries/health/health.js';
import { classifyFile } from '../../domain/file-kind.js';
import { review, type FunctionChange, type ReviewReport } from '../../queries/health/review.js';
import type { Detour } from '../../queries/graph/code-units.js';
import type { Layer, MovedCode, LoopUse, Spot, WayOut } from '../../queries/graph/untangle.js';
import type { CoverageUse } from '../../queries/health/coverage.js';
import { FINDING_RULES, type Finding, type FindingRule } from '../../queries/health/finding.js';
import { COMPLEXITY_LIMITS } from '../../queries/health/findings.js';
import type { LeftOut, SourceSelection } from '../../queries/health/health.js';
import type { SuppressionDecision } from '../../queries/health/suppressions.js';
import { isUnnamed, type FunctionRow } from '../../storage/function-rows.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parseOneOf, parsePositiveInteger } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  queryCommand,
  rowLimit,
  stringArrayArg,
  stringOptionValue,
  type CommandOptions,
} from '../command-kit/command-execution.js';
import { commonFolder, fewEntries, fewFiles, fewNames, fewRows, fileTree, FILES, more, perFile } from './file-tree.js';
import { sections, titled } from '../command-kit/render.js';

/** Findings printed for each rule, and for one alone. */
const WORST_FINDINGS = 5;
const MANY_FINDINGS = 40;

const SELECTION_OPTIONS = [
  option('--include-tests', 'Also tests, fixtures and benchmarks'),
  option('--include-generated', 'Also generated files and copies of other projects'),
  option('--coverage <path>', 'The coverage-final.json of a test run, to find complex functions with too few tests'),
];

function selectionFrom(args: readonly unknown[], opts: CommandOptions): SourceSelection & { coverage?: string } {
  return {
    paths: stringArrayArg(args, 0),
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
    command: 'health [paths...]',
    group: 'Clean up',
    description:
      'Where the project is a mess and what to fix first: complex files, import circles, repeated code, broken rules',
    options: [
      option('--only <rule>', `Only one kind of finding: ${FINDING_RULES.join(', ')}`, parseOneOf(FINDING_RULES)),
      ...SELECTION_OPTIONS,
      option(
        '-n, --limit <n>',
        `Findings per rule (default ${WORST_FINDINGS}, or ${MANY_FINDINGS} with --only)`,
        parsePositiveInteger,
      ),
      option('--full', 'Print every finding and what makes it up'),
      option('--check', 'Exit 1 when a finding follows from the code alone and is not suppressed'),
    ],
    examples: [
      'scip-query health',
      'scip-query health src/payments src/orders',
      'scip-query health --only dependency-cycle --full',
    ],
  },
  {
    query: ({ db, args, opts }) => {
      const report = health(db, { ...selectionFrom(args, opts), only: onlyRule(opts) });
      if (booleanOptionValue(opts, 'check') && report.blocking.length > 0) process.exitCode = 1;
      return report;
    },
    text: (report, { opts }) => {
      const { files, functions, leftOut, findings: all, blocking, suppressions, coverage, unbuiltImports } = report;
      const full = booleanOptionValue(opts, 'full');
      const findings = openFindings(all, suppressions, full);
      const only = onlyRule(opts);
      const limit = rowLimit(opts, only ? MANY_FINDINGS : WORST_FINDINGS);
      const failing =
        blocking.length > 0 && booleanOptionValue(opts, 'check')
          ? [`--check fails on ${blocking.length} of these.`]
          : [];
      if (only)
        return sections(findings.length > 0 ? ruleRows(only, findings, limit, full) : ['No findings.'], failing);
      const skipped = (Object.keys(LEFT_OUT) as LeftOut[]).filter((reason) => leftOut[reason] > 0);
      return sections(
        [
          `${count(files, 'TypeScript and JavaScript file')}, ${count(functions, 'function')}` +
            (skipped.length > 0
              ? `, without ${skipped.map((reason) => LEFT_OUT[reason](leftOut[reason])).join(' and ')}`
              : ''),
          ...(unbuiltImports > 0
            ? [
                `${count(unbuiltImports, 'import')} of files that are not there and that git ignores: build and install first for full answers`,
              ]
            : []),
          ...(coverage ? [coverageSummary(coverage)] : []),
          ...(findings.length === 0 ? ['No findings.'] : []),
        ],
        startingRows(report, limit),
        ...FINDING_RULES.map((rule) => {
          const group = findings.filter((finding) => finding.rule === rule);
          return ruleRows(rule, group, limit, full, `--only ${rule}`);
        }),
        titled(
          `Files that commits keep changing together although nothing connects them: ${report.hiddenCouplings.length}`,
          [
            ...report.hiddenCouplings.slice(0, limit).map(couplingRow),
            ...more(report.hiddenCouplings.length - limit, 'pair'),
          ],
        ),
        [...suppressionRows(suppressions, full), ...failing],
      );
    },
  },
);

const onlyRule = (opts: CommandOptions): FindingRule | undefined =>
  FINDING_RULES.find((rule) => rule === stringOptionValue(opts, 'only'));

/** The findings of one rule, worst first. `section` is what prints the others too. */
function ruleRows(
  rule: FindingRule,
  findings: readonly Finding[],
  limit: number,
  full: boolean,
  section?: string,
): string[] {
  const shown = findings.slice(0, limit);
  const isCircle = rule === 'dependency-cycle';
  const all = section && !isCircle ? ` (${section})` : '';
  const omitted = findings.length > limit ? `, the worst ${limit}${all}` : '';
  const steps = isCircle && !full ? `. Every step: ${section ? `${section} ` : ''}--full` : '';
  return titled(
    `${RULE_TITLES[rule]}: ${findings.length}${omitted}${steps}`,
    isCircle ? shown.flatMap((finding) => circleRows(finding, full)) : findingRows(shown, full, summaryBelowTitle),
  );
}

/** Names of functions printed for one file before `--full`. */
const WORST = 3;

/** The files to untangle first, with what is wrong with each. */
function startingRows({ startWith, commits }: HealthReport, limit: number): string[] {
  const past = commits ? `, and most often changed in the last ${count(commits, 'commit')}` : '';
  return titled(`Start with these files: hardest to follow${past}`, [
    ...fileTree(
      startWith.slice(0, limit).map(({ file, changes, usedBy, complex, circle, repeated }) => ({
        file,
        text: [
          `${count(complex.length, 'function')} over the limits (${fewNames(complex, WORST)})`,
          ...(commits ? [`changed in ${count(changes, 'commit')}`] : []),
          ...(usedBy > 0 ? [`imported by ${count(usedBy, 'file')}`] : []),
          ...(circle > 0 ? [`in a circle of ${circle}`] : []),
          ...(repeated > 0 ? [`${count(repeated, 'function')} repeated elsewhere`] : []),
        ].join(', '),
      })),
    ),
    ...more(startWith.length - limit, 'file'),
  ]);
}

/** A circle with the shortest way around, and what to do so that nothing is left of it. */
function circleRows(finding: Finding, full: boolean): string[] {
  const { id, sites, files = [], wayOut } = finding;
  const folder = commonFolder(files);
  const short = (file: string): string => (file.startsWith(folder) ? file.slice(folder.length) : file);
  const around = [...sites.map(({ file, line }) => `${short(file)}:${line}`), short(sites[0]!.file)].join(' → ');
  return [
    `  ${files.length} files${folder ? ` in ${folder}` : ''}${files.length > sites.length ? ', the shortest way around' : ''}: ${around}`,
    ...(wayOut ? wayOutRows(wayOut, short, full).map((row) => `    ${row}`) : []),
    // With moves, the files stand in their order there.
    ...(full && wayOut?.layers.length === 0 && files.length > sites.length ? fewFiles(files, Infinity, '    ') : []),
    ...(full ? [`    id ${id}`] : []),
  ];
}

const lineRange = ({ startLine, endLine }: { startLine: number; endLine: number }): string =>
  startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`;

type Shorten = (file: string) => string;

function wayOutRows({ detours, loops, layers }: WayOut, short: Shorten, full: boolean): string[] {
  const limit = full ? Infinity : STEPS;
  const few = (rows: readonly string[]): string[] => [
    ...rows.slice(0, limit).map((row) => `  ${row}`),
    ...(rows.length > limit ? [`  … ${rows.length - limit} more`] : []),
  ];
  const moves = layers.flatMap(({ takes }) => takes);
  const steps = [
    titled(
      `Point ${count(detours.length, 'import')} at the files that declare what they bring:`,
      few(detours.map((one) => detourRow(one, short))),
    ),
    titled(
      `Give up ${count(loops.length, 'use')} of code that needs itself across files, as by handing in what it uses:`,
      few(loops.map((one) => loopRow(one, short))),
    ),
    titled(
      `Move ${count(moves.length, 'declaration')}, ${count(moves.reduce(addLines, 0), 'line')}, so that each file needs only those above it:`,
      few(layers.flatMap((layer) => layerRow(layer, short, full))),
    ),
  ];
  return steps.flat();
}

/** Steps of each kind printed for a circle before `--full`. */
const STEPS = 3;

const addLines = (sum: number, { startLine, endLine }: MovedCode): number => sum + endLine - startLine + 1;

const spot = ({ file, line, name }: Spot, short: Shorten): string => `${name || 'code'} (${short(file)}:${line})`;

const loopRow = ({ from, to }: LoopUse, short: Shorten): string =>
  from.name || to.name
    ? `${spot(from, short)} uses ${spot(to, short)}`
    : `${short(from.file)}:${from.line} imports ${short(to.file)}`;

const detourRow = ({ from, line, through, to }: Detour, short: Shorten): string =>
  `${short(from)}:${line} ${short(through)}${to.length > 0 ? ` → ${to.map(short).join(', ')}` : ' (import type)'}`;

/** A file with what moves there. Those that take nothing only say where the others stand. */
function layerRow({ file, takes }: Layer, short: Shorten, full: boolean): string[] {
  if (takes.length === 0) return full ? [short(file!)] : [];
  const from = [...groupBy(takes, (one) => one.file)].map(([source, own]) => {
    const names = own.map(
      ({ name, without, ...lines }) =>
        `${name} ${lineRange(lines)}${without ? ` without ${without.map((one) => one.slice(name.length)).join(', ')}` : ''}`,
    );
    return `${fewNames(names, full ? Infinity : WORST)} from ${short(source)}`;
  });
  return [`${file === null ? '(new file)' : short(file)} ← ${from.join('; ')}`];
}

function couplingRow({ files: [first, second], changes, together, last }: HealthReport['hiddenCouplings'][number]) {
  const day = new Date(last.at * 1000).toISOString().slice(0, 10);
  const subject = last.subject.length > SUBJECT ? `${last.subject.slice(0, SUBJECT - 1)}…` : last.subject;
  return `  ${first} ↔ ${second}  ${together} of ${changes.join(' and ')} commits, last ${day} ${subject}`;
}

/** Characters of a commit's subject. */
const SUBJECT = 60;

const CHANGE_TITLES = { new: 'New findings', worse: 'Worse than before', fixed: 'Fixed' } as const;

export const reviewCommandDescriptor: CommandDescriptor = queryCommand(
  {
    id: 'review',
    command: 'review [paths...]',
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
    query: ({ db, args, opts }) => {
      const report = review(db, { ...selectionFrom(args, opts), base: stringOptionValue(opts, 'base') });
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
        ...functionChangeSections(report.functions, rowLimit(opts, 10)),
        ...affectedSections(report.affected, full),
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

/** Names of what a file uses printed before `--full`. */
const USES = 6;

/** Who has to be looked at after the change, the tests apart because they are to be run. */
function affectedSections(affected: ReviewReport['affected'], full: boolean): string[][] {
  const isTest = ({ file }: { file: string }): boolean => classifyFile(file) === 'test';
  const entries = (files: ReviewReport['affected']): string[] =>
    fewEntries(
      files.map(({ file, uses, mayUse }) => ({
        file,
        text: fewNames([...uses, ...mayUse.map((name) => `?${name}`)], full ? Infinity : USES),
      })),
      full ? Infinity : FILES,
    );
  const [tests, others] = [affected.filter(isTest), affected.filter((one) => !isTest(one))];
  const open = affected.some(({ mayUse }) => mayUse.length > 0)
    ? '. With ?, only through an interface or a base class'
    : '';
  return [
    titled(`Unchanged files that use what changed: ${others.length}${open}`, entries(others)),
    titled(`Unchanged tests that use it: ${tests.length}`, entries(tests)),
  ];
}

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
