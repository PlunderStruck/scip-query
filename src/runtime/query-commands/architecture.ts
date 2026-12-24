import * as queries from '../../queries/index.js';
import type { ArchitectureFileEdge, ArchitectureReport } from '../../queries/graph/architecture.js';
import { count } from '../../queries/health/findings.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { booleanOptionValue, reportCommand, stringOptionValue } from '../command-kit/command-execution.js';
import { option, withJsonOptions } from '../command-kit/command-spec-builders.js';

/** Rows per section and imports per dependency before `--full`. */
const ROWS = 10;
const IMPORTS = 3;

interface Section {
  title: string;
  /** What in `.scipquery.json` makes it a broken rule, or nothing when it is only worth knowing. */
  rule: string | undefined;
  rows: string[];
}

const handleArchitecture = reportCommand({
  commandName: 'architecture',
  query: ({ db, opts }) => queries.architecture(db, { scope: stringOptionValue(opts, 'scope') }),
  emptyMessage: ({ configured }) =>
    configured ? undefined : 'No boundaries are declared. Add architecture.boundaries to .scipquery.json.',
  render: (report, { opts }) => {
    const full = booleanOptionValue(opts, 'full');
    const { coverage, boundaries } = report;
    console.log(
      `${count(coverage.totalFiles, 'file')}, ${coverage.mappedFiles} of them in ${count(boundaries.length, 'boundary', 'boundaries')}` +
        (coverage.scope
          ? `. Only files whose path contains ${coverage.scope}, so circles and unused permissions were not judged.`
          : ''),
    );
    const found = sections(report, full).filter(({ rows }) => rows.length > 0);
    const broken = found.filter(({ rule }) => rule !== undefined);
    console.log(
      broken.length > 0 ? '\nThe declared architecture does not hold.' : '\nThe declared architecture holds.',
    );
    for (const section of broken) printSection(section, full);
    for (const section of found) if (section.rule === undefined) printSection(section, full);
  },
  after: (report) => {
    if (queries.architectureFindingIdentities(report).length > 0) process.exitCode = 1;
  },
});

function printSection({ title, rule, rows }: Section, full: boolean): void {
  const own = rows.filter((row) => !row.startsWith('  ')).length;
  console.log(`\n${title}: ${own}${rule ? `  [${rule}]` : ''}`);
  let shown = 0;
  for (const row of rows) {
    if (!row.startsWith('  ') && ++shown > ROWS && !full) {
      console.log(`  … ${own - ROWS} more; use --full`);
      return;
    }
    console.log(`  ${row}`);
  }
}

/** A row starts at the left; the imports that show it are indented below. */
function sections(report: ArchitectureReport, full: boolean): Section[] {
  const { coverage, policyCoverage: policy } = report;
  const when = (applies: boolean | undefined, rule: string): string | undefined => (applies ? rule : undefined);
  const imports = (examples: readonly ArchitectureFileEdge[]): string[] =>
    (full ? examples : examples.slice(0, IMPORTS)).map(({ fromFile, toFile }) => `  ${fromFile} → ${toFile}`);
  const edge = (
    {
      from,
      to,
      fileEdgeCount,
      examples,
    }: Pick<ArchitectureReport['edges'][number], 'from' | 'to' | 'fileEdgeCount' | 'examples'>,
    note = '',
  ): string[] => [`${from} → ${to}  ${count(fileEdgeCount, 'import')}${note}`, ...imports(examples)];
  return [
    {
      title: 'Dependencies that allowedDependencies does not allow',
      rule: 'allowedDependencies',
      rows: [
        ...report.forbiddenEdges.flatMap((one) => edge(one)),
        ...(report.testForbiddenEdges ?? []).flatMap((one) => edge(one, ' of or by tests')),
      ],
    },
    {
      title: 'Boundaries that depend on each other in a circle',
      rule: when(
        report.cycles.some(({ violatesPolicy }) => violatesPolicy),
        'requireAcyclic',
      ),
      rows: report.cycles.flatMap(({ boundaries, narrowestEdges }) => [
        boundaries.join(', '),
        ...narrowestEdges.slice(0, 1).flatMap((one) => edge(one).map((row) => `  ${row}`)),
      ]),
    },
    {
      title: 'Folders or files of one boundary that depend on each other in a circle',
      rule: when(
        report.coarseBoundaries.some(({ violatesPolicy }) => violatesPolicy),
        'requireResolvedBoundaries',
      ),
      rows: report.coarseBoundaries.flatMap(({ boundary, subUnits, narrowestEdges }) => [
        `${boundary}: ${subUnits.join(', ')}`,
        ...narrowestEdges.slice(0, 1).flatMap((one) => edge(one).map((row) => `  ${row}`)),
      ]),
    },
    {
      title: 'Boundaries over a limit',
      rule: 'maxFiles, maxBoundaryFiles, maxBoundaryFanOut',
      rows: report.boundaryLimits.map(({ boundary, kind, observed, limit }) =>
        kind === 'files'
          ? `${boundary}: ${observed} files, at most ${limit}`
          : `${boundary}: depends on ${observed} boundaries, at most ${limit}`,
      ),
    },
    {
      title: 'Tests that use more than the code they test may',
      rule: 'testPaths',
      rows: report.testBoundaryViolations.map(
        ({ testFile, ownerBoundary, importedBoundary, importedFile }) =>
          `${testFile} (${ownerBoundary}) → ${importedBoundary}, by importing ${importedFile}`,
      ),
    },
    {
      title: 'Files in no boundary',
      rule: when(policy.requiresCompleteCoverage, 'requireCompleteCoverage'),
      rows: coverage.unmappedFiles,
    },
    {
      title: 'Files in several boundaries',
      rule: when(policy.requiresCompleteCoverage, 'requireCompleteCoverage'),
      rows: coverage.ambiguousFiles.map(({ file, boundaries }) => `${file}: ${boundaries.join(', ')}`),
    },
    {
      title: 'Boundaries without a row in allowedDependencies, which may depend on anything',
      rule: when(policy.requiresCompletePolicy, 'requireCompletePolicy'),
      rows: policy.missingRows,
    },
    {
      title: 'Allowed dependencies that nothing uses',
      rule: when(policy.requiresMinimalPolicy, 'requireMinimalPolicy'),
      rows: report.staleAllowances.map(({ from, to }) => `${from} → ${to}`),
    },
    {
      title: 'Imports that match no file, for whose boundaries unused permissions are not listed',
      rule: undefined,
      rows: (coverage.brokenImports ?? []).map(({ file, line, specifier }) => `${file}:${line} ${specifier}`),
    },
    ...(full
      ? [
          {
            title: 'Every dependency between boundaries',
            rule: undefined,
            rows: report.edges.flatMap((one) => edge(one)),
          },
        ]
      : []),
  ];
}

export const architectureCommandDescriptor: CommandDescriptor = {
  id: 'architecture',
  command: 'architecture',
  group: 'Clean up',
  description: 'Whether the project keeps the boundaries and dependency rules in its .scipquery.json',
  options: withJsonOptions([
    option('-s, --scope <path>', 'Only files whose path contains this'),
    option('--full', 'Print every row, and every dependency between boundaries'),
  ]),
  examples: ['scip-query architecture'],
  handler: handleArchitecture,
};
