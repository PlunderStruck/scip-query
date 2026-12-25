import { count, percent } from '../../domain/wording.js';
import type { ArchitectureConfig } from '../../domain/config-types.js';
import type { FileImport } from '../../storage/file-imports.js';
import { FUNCTION_TRAITS, type ComplexityPoint, type FunctionRow } from '../../storage/function-rows.js';
import { analyzeArchitectureGraph, testFiles, type ArchitectureReport } from '../graph/architecture.js';
import { partOf } from '../graph/boundary-parts.js';
import { importGraph, type DependencyCycle } from '../graph/cycles.js';
import type { WayOut } from '../graph/untangle.js';
import { nameInFile } from '../../symbols/symbol-parser.js';
import { architectureBoundaryForFile } from '../../domain/architecture-config.js';
import { LEAST_COPIED_TOKENS, type Copy } from './copies.js';
import type { FunctionCoverage } from './coverage.js';
import type { Finding, FindingSite } from './finding.js';
import type { SharedCalls } from './shared-calls.js';

/** A function above either is worth a second look. */
export const COMPLEXITY_LIMITS = { cyclomatic: 10, cognitive: 15 } as const;
const CRAP_LIMIT = 30;

const functionSite = ({ file, name, startLine }: FunctionRow): FindingSite => ({
  file,
  line: startLine + 1,
  name,
});

export const isComplex = ({ cyclomatic, cognitive }: Pick<FunctionRow, 'cyclomatic' | 'cognitive'>): boolean =>
  cyclomatic > COMPLEXITY_LIMITS.cyclomatic || cognitive > COMPLEXITY_LIMITS.cognitive;

/** How many times over the limit a function is. */
const excess = ({ cyclomatic, cognitive }: FunctionRow): number =>
  Math.max(cyclomatic / COMPLEXITY_LIMITS.cyclomatic, cognitive / COMPLEXITY_LIMITS.cognitive);

export function complexityFindings(
  functions: readonly FunctionRow[],
  pointsOf: (row: FunctionRow) => readonly ComplexityPoint[] = () => [],
): Finding[] {
  const sameName = new Map<string, number>();
  return functions.filter(isComplex).map((row) => {
    const name = `complexity:${row.file}:${row.name}`;
    const earlier = sameName.get(name) ?? 0;
    sameName.set(name, earlier + 1);
    return {
      id: earlier === 0 ? name : `${name}~${earlier + 1}`,
      rule: 'complexity',
      evidence: 'derived',
      summary: `${row.name}: cyclomatic ${row.cyclomatic}, cognitive ${row.cognitive}`,
      sites: [functionSite(row)],
      score: excess(row),
      details: pointsOf(row)
        .filter(({ cognitive }) => cognitive > 1)
        .map(({ line, column, kind, cognitive }) => `${row.file}:${line + 1}:${column + 1} ${kind} adds ${cognitive}`),
    };
  });
}

/** Functions that say themselves that nobody wrote them yet. */
export const unfinishedFindings = (functions: readonly FunctionRow[]): Finding[] =>
  functions.filter(isUnfinished).map((row) => ({
    id: `unfinished:${row.file}:${row.name}`,
    rule: 'unfinished',
    evidence: 'candidate',
    summary: `${row.name} is still to be written`,
    sites: [functionSite(row)],
    score: 1,
    details: [],
  }));

const isUnfinished = ({ traits }: FunctionRow): boolean => (traits & FUNCTION_TRAITS.unfinished) !== 0;

/** Functions whose bodies are the same apart from the names they declare themselves. */
export function duplicationFindings(groups: Iterable<readonly FunctionRow[]>): Finding[] {
  return [...groups]
    .filter(({ length }) => length > 1)
    .map((group) => {
      const [first] = group as [FunctionRow];
      const identical = group.every(({ body }) => body === first.body);
      return {
        id: `duplication:${first.shape.toString(16)}`,
        rule: 'duplication',
        evidence: 'candidate',
        summary: `${group.length} functions with ${identical ? 'the same body' : 'the same body after renaming'}, ${first.tokens} tokens each`,
        sites: group.map(functionSite),
        score: first.tokens * (group.length - 1),
        details: [],
      };
    });
}

/** A new function nearly the same as one that was there. */
export const nearCopyFinding = (row: FunctionRow, { row: other, alike }: Copy): Finding => ({
  id: `duplication:${row.file}:${row.name}`,
  rule: 'duplication',
  evidence: 'candidate',
  summary: `${row.name} is ${percent(alike)} the same as ${other.name}`,
  sites: [functionSite(row), functionSite(other)],
  score: row.tokens,
  details: [],
});

/** Functions that still do by hand what a new one does. */
export const sameCallsFinding = (row: FunctionRow, others: readonly SharedCalls[]): Finding => ({
  id: `duplication:calls:${row.file}:${row.name}`,
  rule: 'duplication',
  evidence: 'candidate',
  summary: `${count(others.length, 'function')} ${others.length === 1 ? 'makes' : 'make'} the same calls as ${row.name} without using it`,
  sites: [
    functionSite(row),
    ...others.map(({ caller }) => ({
      file: caller.relativePath,
      line: caller.startLine + 1,
      name: nameInFile(caller.symbol),
    })),
  ],
  score: others.length,
  details: others.map(
    ({ caller, shared }) =>
      `${nameInFile(caller.symbol)} calls ${shared.map((symbol) => nameInFile(symbol)).join(', ')}`,
  ),
});

export function groupByShape(functions: Iterable<FunctionRow>): Map<number, FunctionRow[]> {
  const groups = new Map<number, FunctionRow[]>();
  for (const row of functions) {
    if (row.tokens < LEAST_COPIED_TOKENS) continue;
    const group = groups.get(row.shape);
    if (group) group.push(row);
    else groups.set(row.shape, [row]);
  }
  return groups;
}

export const cycleFinding = ({ files, steps }: DependencyCycle, wayOut?: WayOut): Finding => ({
  id: `dependency-cycle:${files.length > 4 ? `${files[0]}+${files.length - 1}` : files.join('+')}`,
  rule: 'dependency-cycle',
  evidence: 'derived',
  summary: `${files.length} files import each other in ${files.length > steps.length ? 'circles' : 'a circle'}`,
  sites: steps.map(({ from, line }) => ({ file: from, line: line + 1 })),
  score: files.length,
  details: [],
  files,
  ...(wayOut ? { wayOut: countedFromOne(wayOut) } : {}),
});

const countedFromOne = ({ detours, loops, layers }: WayOut): WayOut => ({
  detours: detours.map((one) => ({ ...one, line: one.line + 1 })),
  loops: loops.map(({ from, to }) => ({ from: { ...from, line: from.line + 1 }, to: { ...to, line: to.line + 1 } })),
  layers: layers.map(({ file, takes }) => ({
    file,
    takes: takes.map((one) => ({ ...one, startLine: one.startLine + 1, endLine: one.endLine + 1 })),
  })),
});

export function brokenImportFindings(imports: readonly FileImport[]): Finding[] {
  const seen = new Set<string>();
  return imports
    .filter(({ destination }) => destination === 'nowhere')
    .flatMap(({ file, specifier, line }) => {
      const id = `broken-dependency:${file}:${specifier}`;
      if (seen.has(id)) return [];
      seen.add(id);
      return {
        id,
        rule: 'broken-dependency' as const,
        // A generated file may be missing only because nothing has generated it yet.
        evidence: 'candidate' as const,
        summary: `${JSON.stringify(specifier)} matches no file`,
        sites: [{ file, line: line + 1 }],
        score: 1,
        details: [],
      };
    });
}

export function riskFindings(functions: readonly (readonly [FunctionRow, FunctionCoverage])[]): Finding[] {
  return functions.flatMap(([row, coverage]) =>
    coverage.crap >= CRAP_LIMIT
      ? {
          id: `crap:${row.file}:${row.name}`,
          rule: 'crap' as const,
          evidence: 'derived' as const,
          summary: `${row.name}: cyclomatic ${row.cyclomatic} with ${percent(coverage.coveredLines / coverage.measuredLines)} of its lines tested, CRAP ${Math.round(coverage.crap)}`,
          sites: [functionSite(row)],
          score: Number(coverage.crap.toFixed(2)),
          details: [],
        }
      : [],
  );
}

/** What `architecture` reports about code that ships, for all files and imports of a project. */
export function architectureFindings(
  files: readonly string[],
  imports: readonly FileImport[],
  config: ArchitectureConfig | undefined,
  isModuleHierarchyFile: (file: string) => boolean,
): Finding[] {
  if (!config || config.boundaries.length === 0) return [];
  const report = analyzeArchitectureGraph(importGraph(imports), files, config, { isModuleHierarchyFile });
  const owners = new Map(files.map((file) => [file, architectureBoundaryForFile(config, file)]));
  const tests = testFiles(files, config);
  const sitesOf = (isMeant: (file: string, target: string) => boolean): { sites: FindingSite[]; details: string[] } => {
    const meant = imports.filter(
      ({ file, target }) => target !== null && !tests.has(file) && !tests.has(target) && isMeant(file, target),
    );
    return {
      sites: meant.map(({ file, line }) => ({ file, line: line + 1 })),
      details: meant.map(({ file, line, target }) => `${file}:${line + 1} imports ${target}`),
    };
  };
  const sitesBetween = (crosses: (from: string, to: string) => boolean): ReturnType<typeof sitesOf> =>
    sitesOf((file, target) => {
      const [from, to] = [owners.get(file), owners.get(target)];
      return Boolean(from && to && from !== to && crosses(from, to));
    });
  return [
    ...report.forbiddenEdges.map(({ from, to, fileEdgeCount }) => ({
      ...architectureFinding(
        `${from}:${to}`,
        `${from} may not depend on ${to}, but ${count(fileEdgeCount, 'file pair')} do`,
      ),
      ...sitesBetween((source, target) => source === from && target === to),
      score: fileEdgeCount,
    })),
    ...report.cycles
      .filter(({ violatesPolicy }) => violatesPolicy)
      .map(({ boundaries }) => ({
        ...architectureFinding(
          `group-cycle:${[...boundaries].sort().join('+')}`,
          `${boundaries.join(', ')} depend on each other in a circle, which requireAcyclic forbids`,
        ),
        ...sitesBetween((source, target) => boundaries.includes(source) && boundaries.includes(target)),
        score: boundaries.length,
      })),
    ...report.coarseBoundaries
      .filter(({ violatesPolicy }) => violatesPolicy)
      .map(({ boundary, subUnits }) => {
        const part = partOf(config, boundary);
        const isInside = (file: string): boolean =>
          owners.get(file) === boundary && !isModuleHierarchyFile(file) && subUnits.includes(part(file));
        return {
          ...architectureFinding(
            `inside:${boundary}:${subUnits.join('+')}`,
            `${subUnits.join(', ')} in ${boundary} depend on each other in a circle, which requireResolvedBoundaries forbids`,
          ),
          ...sitesOf((file, target) => part(file) !== part(target) && isInside(file) && isInside(target)),
          score: subUnits.length,
        };
      }),
    ...report.boundaryLimits.map(({ boundary, kind, observed, limit }) => ({
      ...architectureFinding(
        `limit:${boundary}:${kind}`,
        `${boundary} has ${observed} ${kind === 'files' ? 'files' : 'dependencies'}, over its limit of ${limit}`,
      ),
      score: observed / limit,
    })),
    ...unownedFileFindings(report),
    ...policyFindings(report, new Set(imports.filter(leadsNowhere).map(({ file }) => owners.get(file)))),
  ];
}

const leadsNowhere = ({ destination }: FileImport): boolean => destination === 'nowhere';

/** What `requireCompletePolicy` and `requireMinimalPolicy` ask of the rules themselves. */
function policyFindings(
  { policyCoverage, staleAllowances }: ArchitectureReport,
  withBrokenImports: ReadonlySet<string | null | undefined>,
): Finding[] {
  return [
    ...(policyCoverage.requiresCompletePolicy ? policyCoverage.missingRows : []).map((boundary) =>
      architectureFinding(`missing-row:${boundary}`, `${boundary} has no row in allowedDependencies`),
    ),
    ...(policyCoverage.requiresMinimalPolicy ? staleAllowances : [])
      // The import that needs it may be the one that leads nowhere.
      .filter(({ from }) => !withBrokenImports.has(from))
      .map(({ from, to }) =>
        architectureFinding(`unused-allowance:${from}:${to}`, `${from} may depend on ${to}, but does not`),
      ),
  ];
}

function unownedFileFindings({ coverage, policyCoverage }: ArchitectureReport): Finding[] {
  if (!policyCoverage.requiresCompleteCoverage) return [];
  return [
    ...coverage.unmappedFiles.map((file) => ({
      ...architectureFinding(`unmapped:${file}`, `${file} belongs to no boundary`),
      sites: [{ file, line: 1 }],
    })),
    ...coverage.ambiguousFiles.map(({ file, boundaries }) => ({
      ...architectureFinding(`ambiguous:${file}`, `${file} belongs to ${boundaries.join(' and ')}`),
      sites: [{ file, line: 1 }],
    })),
  ];
}

const architectureFinding = (id: string, summary: string): Finding => ({
  id: `architecture:${id}`,
  rule: 'architecture',
  evidence: 'derived',
  summary,
  sites: [],
  score: 1,
  details: [],
});
