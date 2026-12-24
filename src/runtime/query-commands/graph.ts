import * as queries from '../../queries/index.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import {
  agentContract,
  doc,
  fixedClaimFamily,
  mixedClaimContract,
  option,
  withJsonOption,
} from '../command-kit/command-spec-builders.js';
import { booleanOptionValue, reportCommand, stringOptionValue } from '../command-kit/command-execution.js';
import { nameInFile } from '../../domain/scip-symbol.js';
import { displayLine } from '../render.js';
import { sectionedQueryCommand } from '../command-kit/query-command-builders.js';
import { symbolResolutionBefore, symbolResolutionEmptyMessage, withSymbolResolutionJson } from './symbol-resolution.js';

/** Files listed per circle before `--full`. */
const CIRCLE_FILES = 12;

const handleCycles = reportCommand({
  commandName: 'cycles',
  query: ({ db, opts }) => queries.cycles(db, { scope: stringOptionValue(opts, 'scope') }),
  emptyMessage: (found) => (found.length === 0 ? 'No files depend on each other in a circle.' : undefined),
  render: (found, { opts }) => {
    const full = booleanOptionValue(opts, 'full');
    const load = found.filter(({ kind }) => kind === 'load');
    const others = found.filter(({ kind }) => kind !== 'load');
    console.log(
      load.length > 0
        ? `${load.length} circle(s) of files that import each other while modules load:`
        : 'No files import each other in a circle while modules load.',
    );
    for (const cycle of load) printCycle(cycle, full);
    if (others.length === 0) return;
    console.log(
      `\n${others.length} more ${full ? 'exist' : 'exist, listed with --full,'} only through type imports, import(), require() or uses of symbols, which do nothing while modules load${full ? ':' : '.'}`,
    );
    if (full) for (const cycle of others) printCycle(cycle, full);
  },
});

function printCycle({ files, steps }: queries.DependencyCycle, full: boolean): void {
  console.log(
    files.length > steps.length ? `\n  ${files.length} files; the shortest way around:` : `\n  ${files.length} files:`,
  );
  for (const { from, to, line } of steps) console.log(`    ${from}${line === undefined ? '' : `:${line + 1}`} → ${to}`);
  if (files.length === steps.length) return;
  const shown = full ? files : files.slice(0, CIRCLE_FILES);
  console.log(
    `    all: ${shown.join(', ')}${shown.length < files.length ? `, … ${files.length - shown.length} more` : ''}`,
  );
}

const handleArchitecture = reportCommand({
  commandName: 'architecture',
  query: ({ db, opts }) => queries.architecture(db, { scope: stringOptionValue(opts, 'scope') }),
  emptyMessage: (result) =>
    result.configured
      ? undefined
      : 'No architecture boundaries configured. Add architecture.boundaries to .scipquery.json.',
  render: (result) => {
    renderArchitectureOverview(result);
    renderArchitecturePolicyGaps(result);
    renderArchitectureDependencies(result);
    renderArchitectureLimits(result);
    renderArchitectureFragility(result);
    renderCoarseArchitectureBoundaries(result);
    renderArchitectureBoundaryGraph(result);
    renderArchitectureCycles(result);
  },
  after: (result) => {
    if (queries.architectureFindingIdentities(result).length > 0) process.exitCode = 1;
  },
});

/** How many imports that match no file are named; the rest are in the JSON report. */
const BROKEN_IMPORTS = 5;

type ArchitectureReport = ReturnType<typeof queries.architecture>;

function renderArchitectureOverview(result: ArchitectureReport): void {
  const enforcedFindings = queries.architectureFindingIdentities(result);
  for (const limitation of result.coverage.limitations ?? []) console.log(`Scope limitation: ${limitation}`);
  const { brokenImports = [] } = result.coverage;
  if (brokenImports.length > 0) {
    console.log(
      `${brokenImports.length} import(s) match no file, so unused allowances of the boundaries they are in are not listed:`,
    );
    for (const { file, line, specifier } of brokenImports.slice(0, BROKEN_IMPORTS))
      console.log(`  ${file}:${line} ${specifier}`);
    if (brokenImports.length > BROKEN_IMPORTS)
      console.log(`  … ${brokenImports.length - BROKEN_IMPORTS} more, all listed by --json`);
  }
  console.log(
    `Mapped ${result.coverage.mappedFiles}/${result.coverage.totalFiles} indexed file(s) across ` +
      `${result.boundaries.length} boundary(ies); ${result.policyCoverage.declaredRows}/` +
      `${result.policyCoverage.totalBoundaries} dependency row(s) declared.`,
  );
  if (enforcedFindings.length === 0) {
    console.log(
      result.configured
        ? result.coverage.scope
          ? 'No configured violation observed in this scoped projection; repository-wide checks remain unevaluated.'
          : 'Configured architecture checks passed; undeclared dependency directions remain unknown.'
        : 'No architecture policy is configured.',
    );
  } else {
    console.log(
      `Architecture policy failed with ${enforcedFindings.length} enforced finding(s). ` +
        'Update the code or narrow the declared policy before treating the structure as clean.',
    );
  }
  if (result.dependencyRoles)
    console.log(
      `${result.dependencyRoles.excludedTestEdges} test-related file edges excluded from production groups. ${result.dependencyRoles.cycleMeaning}`,
    );
}

function renderArchitecturePolicyGaps(result: ArchitectureReport): void {
  if (result.policyCoverage.missingRows.length > 0) {
    const policy = result.policyCoverage.requiresCompletePolicy ? ' [violates requireCompletePolicy]' : '';
    console.log(`Missing dependency rows: ${result.policyCoverage.missingRows.join(', ')}${policy}`);
  }
  if (result.coverage.unmappedFiles.length > 0) {
    const policy = result.policyCoverage.requiresCompleteCoverage ? ' [violates requireCompleteCoverage]' : '';
    console.log(`Unmapped files: ${result.coverage.unmappedFiles.length}${policy}`);
  }
  if (result.coverage.ambiguousFiles.length > 0) {
    const policy = result.policyCoverage.requiresCompleteCoverage ? ' [violates requireCompleteCoverage]' : '';
    console.log(`Ambiguous files: ${result.coverage.ambiguousFiles.length}${policy}`);
    for (const row of result.coverage.ambiguousFiles.slice(0, 5)) {
      console.log(`  ${row.file} -> ${row.boundaries.join(', ')}`);
    }
  }
}

function renderArchitectureDependencies(result: ArchitectureReport): void {
  if (result.forbiddenEdges.length > 0) {
    console.log(`\nForbidden boundary edges (${result.forbiddenEdges.length}):`);
    for (const edge of result.forbiddenEdges) {
      console.log(
        `  ${edge.from} -> ${edge.to}: ${edge.fileEdgeCount} file edge(s), ` +
          `${edge.importerCount} importer(s), ${edge.importedFileCount} imported file(s)`,
      );
      for (const example of edge.examples) console.log(`    ${example.fromFile} -> ${example.toFile}`);
    }
  } else {
    console.log('\nNo forbidden dependency edges found.');
  }

  if (result.testForbiddenEdges?.length) {
    console.log(`\nTest imports violating explicit boundary rows (${result.testForbiddenEdges.length}):`);
    for (const edge of result.testForbiddenEdges)
      console.log(`  ${edge.from} -> ${edge.to}: ${edge.fileEdgeCount} test-related dependencies`);
  }
  if (result.staleAllowances.length > 0) {
    const policy = result.policyCoverage.requiresMinimalPolicy ? ' [violates requireMinimalPolicy]' : '';
    console.log(
      `\nStale dependency allowances (${result.staleAllowances.length}): declared but unused, ` +
        `so the policy is wider than the code requires.${policy}`,
    );
    for (const row of result.staleAllowances) console.log(`  ${row.from} -> ${row.to}`);
  }
}

function renderArchitectureLimits(result: ArchitectureReport): void {
  if (result.boundaryLimits.length > 0) {
    console.log(`\nBoundaries over configured limits (${result.boundaryLimits.length}):`);
    for (const limit of result.boundaryLimits) {
      console.log(`  ${limit.boundary}: ${limit.kind} ${limit.observed} exceeds limit ${limit.limit}`);
    }
  }

  if (result.testBoundaryViolations.length > 0) {
    console.log(
      `\nTest boundary violations (${result.testBoundaryViolations.length}): a test reaches further ` +
        'than the boundary of the code it covers is allowed to reach.',
    );
    for (const row of result.testBoundaryViolations.slice(0, 20)) {
      const owner = row.ownerBoundary ?? '(no subject found)';
      console.log(`  ${row.testFile} [${owner}] -> ${row.importedBoundary} (${row.importedFile})`);
    }
    if (result.testBoundaryViolations.length > 20) {
      console.log(`  ... +${result.testBoundaryViolations.length - 20} more`);
    }
  }
}

function renderArchitectureFragility(result: ArchitectureReport): void {
  if (result.fragileEdges.length > 0) {
    console.log(
      `\nSingle-import boundary edges (${result.fragileEdges.length} of ${result.edges.length}): ` +
        'the whole boundary dependency is carried by one file-level import. ' +
        'Breadth alone does not establish importance -- inspect before concluding either way.',
    );
    for (const edge of result.fragileEdges.slice(0, 10)) {
      const example = edge.examples[0];
      console.log(`  ${edge.from} -> ${edge.to}${example ? `  (${example.fromFile} -> ${example.toFile})` : ''}`);
    }
    if (result.fragileEdges.length > 10) console.log(`  ... +${result.fragileEdges.length - 10} more`);
  }
}

function renderCoarseArchitectureBoundaries(result: ArchitectureReport): void {
  if (result.coarseBoundaries.length > 0) {
    console.log(
      `\nBoundaries too coarse to check (${result.coarseBoundaries.length}): ` +
        'these own an internal dependency cycle that the boundary graph cannot express, ' +
        'so requireAcyclic reports nothing about the code inside them.',
    );
    for (const finding of result.coarseBoundaries) {
      console.log(`  ${finding.boundary}: ${finding.subUnits.join(' <-> ')}`);
      for (const edge of finding.narrowestEdges) {
        console.log(`    narrowest: ${edge.from} -> ${edge.to} (${edge.fileEdgeCount} file edge(s))`);
        for (const example of edge.examples.slice(0, 3)) {
          console.log(`      ${example.fromFile} -> ${example.toFile}`);
        }
      }
    }
  }
}

function renderArchitectureBoundaryGraph(result: ArchitectureReport): void {
  if (result.edges.length > 0) {
    console.log(`\nBoundary graph (${result.edges.length} directed edge(s)):`);
    for (const edge of result.edges) {
      console.log(
        `  ${edge.from} -> ${edge.to}  ${edge.policyStatus.padEnd(10)}  ` + `${edge.fileEdgeCount} file edge(s)`,
      );
    }
  }

  if (result.reciprocalPairs.length > 0) {
    console.log(`\nReciprocal boundary pairs (${result.reciprocalPairs.length}):`);
    for (const pair of result.reciprocalPairs) {
      console.log(
        `  ${pair.boundaries[0]} <-> ${pair.boundaries[1]}  ` +
          `${pair.forward.fileEdgeCount}/${pair.reverse.fileEdgeCount} file edge(s)`,
      );
    }
  }
}

function renderArchitectureCycles(result: ArchitectureReport): void {
  if (result.cycles.length > 0) {
    console.log(`\nStrongly connected boundary groups (${result.cycles.length}):`);
    for (const cycle of result.cycles) {
      const policy = cycle.violatesPolicy ? ' [violates requireAcyclic]' : '';
      console.log(`  { ${cycle.boundaries.join(', ')} }${policy} [${cycle.origin ?? 'group origin unavailable'}]`);
      if (cycle.fileCycleMembers?.length)
        console.log(`    file-cycle members (types included): ${cycle.fileCycleMembers.join(', ')}`);
      for (const edge of cycle.narrowestEdges) {
        console.log(`    inspect ${edge.from} -> ${edge.to}: ${edge.fileEdgeCount} file edge(s)`);
      }
    }
  }
}

type CallEdge = NonNullable<ReturnType<typeof queries.callGraph>>['callers'][number];

function edgeName(edge: CallEdge): string {
  return edge.symbol === edge.file ? edge.shortName : nameInFile(edge.symbol);
}

function callerText(edge: CallEdge): string {
  const place = edge.line === undefined ? edge.file : `${edge.file}:${displayLine(edge.line)}`;
  return `  ${place}  ${edgeName(edge)}${callQualifier(edge)}`;
}

function calleeText(edge: CallEdge): string {
  const at = edge.line === undefined ? '' : ` at line ${displayLine(edge.line)}`;
  return `  ${edge.file}  ${edgeName(edge)}${at}${callQualifier(edge)}`;
}

/** Says what a row does not prove; a plain compiler-bound call needs no note. */
function callQualifier(edge: CallEdge): string {
  if (edge.evidenceSource === 'scip-declaration')
    return '  [through an interface or base class; may run another implementation]';
  if (edge.relationship === 'reference-candidate') return '  [uses it without calling it here]';
  return edge.interaction ? `  [${edge.interaction}]` : '';
}

export const graphQueryCommandDescriptors: CommandDescriptor[] = [
  {
    id: 'cycles',
    command: 'cycles',
    description: 'Files that import each other in a circle, with the shortest way around and its import lines',
    agent: agentContract(
      'Which file dependency cycles exist?',
      'dependency-cycle file chains',
      [],
      'complete',
      'repository',
    ),
    options: withJsonOption([
      option('-s, --scope <path>', 'Only circles with a file whose path contains this'),
      option('--full', 'Also circles that do nothing while modules load, and every file of each'),
    ]),
    renderShape: 'custom',
    docs: doc('Graph'),
    handler: handleCycles,
  },
  {
    id: 'architecture',
    command: 'architecture',
    description: 'Evaluate project-owned architectural boundaries and dependency rules',
    agent: agentContract(
      'Does the repository obey its declared architecture boundaries?',
      'boundary coverage and dependency-rule violations',
      [],
      'complete',
      'repository',
    ),
    options: withJsonOption([option('-s, --scope <path>', 'Limit to files matching path')]),
    evidence: 'mixed',
    claims: mixedClaimContract(
      ['index-generation', 'live-workspace'],
      [
        fixedClaimFamily('declared-policy', 'boundaries', 'repository-source'),
        fixedClaimFamily('dependency-observations', 'edges', 'compiler-graph'),
        fixedClaimFamily('policy-findings', 'forbiddenEdges', 'compiler-graph'),
      ],
    ),
    renderShape: 'custom',
    docs: doc('Graph', ['scip-query architecture --json']),
    handler: handleArchitecture,
  },
  sectionedQueryCommand({
    id: 'call-graph',
    command: 'call-graph <symbol>',
    description: 'Show static may-call edges with exact/candidate evidence and explicit blind spots',
    agent: agentContract(
      'Who calls this symbol and what does it call?',
      'caller and callee symbol identities, files, evidence strengths, and static-analysis blind spots',
      ['symbol'],
      'bounded',
    ),
    docs: doc('Graph'),
    query: ({ db, args }) => queries.callGraph(db, String(args[0])),
    emptyMessage: (result, { db, args }) =>
      result ? undefined : symbolResolutionEmptyMessage(db, String(args[0]), 'Symbol not found.'),
    before: (result, { db, args }) => {
      if (result) {
        symbolResolutionBefore(db, String(args[0]));
        console.log(`Symbol: ${result.shortName}\n`);
      }
    },
    toJson: (result, { db, args }) => withSymbolResolutionJson(db, String(args[0]), result, 'callGraph'),
    sections: (result) =>
      result
        ? [
            {
              title: `CALLERS (${result.callers.length})`,
              rows: result.callers.map(callerText),
            },
            {
              title: `CALLEES (${result.callees.length})`,
              rows: result.callees.map(calleeText),
            },
            {
              title: 'COVERAGE',
              rows: [
                `  ${result.coverage.scope}`,
                ...result.coverage.blindSpots.map((blindSpot) => `  Blind spot: ${blindSpot}`),
              ],
            },
          ]
        : [],
  }),
];
