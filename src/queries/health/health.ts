import type { ScipDatabase } from '../../storage/db.js';
import { projectImports, type FileImport } from '../../storage/file-imports.js';
import { complexityPoints, FUNCTION_TRAITS, functionsWhere, type FunctionRow } from '../../storage/function-rows.js';
import { latestCommits, type ChangedTogether } from '../../analysis/git-history.js';
import { isModuleHierarchyFile } from '../graph/boundary-parts.js';
import { loadCycles } from '../graph/cycles.js';
import { wayOut } from '../graph/untangle.js';
import { hiddenCouplings } from './hidden-couplings.js';
import { startingPoints, type StartingPoint } from './starting-points.js';
import { LEAST_COPIED_TOKENS, outermost } from './copies.js';
import { functionCoverage, type CoverageUse } from './coverage.js';
import { byImportance, type Finding, type FindingRule } from './finding.js';
import {
  architectureFindings,
  brokenImportFindings,
  complexityFindings,
  COMPLEXITY_LIMITS,
  cycleFinding,
  duplicationFindings,
  groupByShape,
  riskFindings,
  unfinishedFindings,
} from './findings.js';
import { SourceScope, type LeftOut, type SourceSelection } from '../../analysis/source-roles.js';
import { unbuiltImports } from './unbuilt-imports.js';
import { judgeSuppressions, type SuppressionDecision } from './suppressions.js';

export type { LeftOut, SourceSelection } from '../../analysis/source-roles.js';

export interface HealthOptions extends SourceSelection {
  /** The `coverage-final.json` of a test run. Without one the report says nothing about untested code. */
  coverage?: string;
  /** The only kind of finding to report. */
  only?: FindingRule;
}

export interface HealthReport {
  files: number;
  functions: number;
  /** Files not looked at, by reason. */
  leftOut: Record<LeftOut, number>;
  /** Imports of files that are not there and that git ignores, as before a build or an installation. */
  unbuiltImports: number;
  findings: Finding[];
  /** Files worth untangling before others. */
  startWith: StartingPoint[];
  /** Files that commits keep changing together although nothing connects them. */
  hiddenCouplings: ChangedTogether[];
  /** Commits looked at for both, or null when the git history is missing or too short to tell. */
  commits: number | null;
  /** Findings that follow from the code alone and that nobody accepted. */
  blocking: string[];
  suppressions: SuppressionDecision[];
  /** Present when a coverage report was given. */
  coverage?: CoverageUse;
}

const COMMITS = 2_000;
/** A history shorter than this, as after a shallow clone, says nothing about which files change often. */
const FEW_COMMITS = 20;

/** What is wrong, risky or hard to follow in the TypeScript and JavaScript of a project. */
export function health(db: ScipDatabase, { coverage, only, ...selection }: HealthOptions = {}): HealthReport {
  const scope = new SourceScope(db, selection);
  const documents = engineDocuments(db);
  const files = documents.filter(({ path }) => scope.has(path));
  const everyImport = projectImports(db);
  const imports = scope.importsAmong(everyImport);
  const unbuilt = unbuiltImports(db.config.projectRoot, imports);
  const complex = functionsWhere(
    db,
    'f.cyclomatic > ? OR f.cognitive > ?',
    COMPLEXITY_LIMITS.cyclomatic,
    COMPLEXITY_LIMITS.cognitive,
  );
  const tested = coverage
    ? functionCoverage(
        db,
        files.map(({ path }) => path),
        coverage,
      )
    : undefined;
  const loads = scope.loadsAmong(everyImport);
  const circles = loadCycles(loads).filter((circle) => circle.files.some((file) => scope.has(file)));
  const all = [
    ...brokenImportFindings(imports.filter((one) => !unbuilt.has(one))),
    ...architectureFindings(
      documents.map(({ path }) => path),
      everyImport,
      db.config.architecture,
      (file) => isModuleHierarchyFile(db, file),
    ),
    ...circles.map((circle) => cycleFinding(circle, wayOut(db, circle.files, loads))),
    ...complexityFindings(
      complex.filter(({ file }) => scope.has(file)),
      (row) => complexityPoints(db, row),
    ),
    ...riskFindings(tested?.rows ?? []),
    ...unfinishedFindings(functionsWhere(db, 'f.traits & ?', FUNCTION_TRAITS.unfinished)),
    ...duplicationFindings(
      outermost(
        [...groupByShape(repeatedFunctions(db).filter(({ file }) => scope.covers(file))).values()],
        (group) => group,
      ),
    ),
  ]
    .filter(({ sites }) => sites.length === 0 || sites.some(({ file }) => scope.has(file)))
    .sort(byImportance);
  const { decisions, accepted } = judgeSuppressions(db, all);
  const history = latestCommits(db.config.projectRoot, COMMITS);
  const commits = history && history.length >= FEW_COMMITS ? history : null;
  const open = all.filter(({ id }) => !accepted.has(id));
  const findings = only ? all.filter(({ rule }) => rule === only) : all;
  return {
    files: files.length,
    functions: files.reduce((sum, { functions }) => sum + functions, 0),
    leftOut: scope.leftOut,
    unbuiltImports: unbuilt.size,
    findings,
    startWith: startingPoints(open, commits ?? [], importersOf(imports)).filter(({ file }) => scope.has(file)),
    hiddenCouplings: hiddenCouplings(db, commits ?? []).filter(({ files: pair }) =>
      pair.some((file) => scope.has(file)),
    ),
    commits: commits?.length ?? null,
    blocking: findings.filter(({ id, evidence }) => evidence === 'derived' && !accepted.has(id)).map(({ id }) => id),
    suppressions: decisions,
    ...(tested ? { coverage: tested.use } : {}),
  };
}

function importersOf(imports: readonly FileImport[]): Map<string, number> {
  const importers = new Map<string, Set<string>>();
  for (const { file, target } of imports)
    if (target && target !== file) importers.set(target, (importers.get(target) ?? new Set()).add(file));
  return new Map([...importers].map(([file, users]) => [file, users.size]));
}

/** TypeScript and JavaScript files, with how many functions each has. */
export function engineDocuments(db: ScipDatabase): { path: string; functions: number }[] {
  return db.all<{ path: string; functions: number }>(
    `SELECT relative_path AS path, (SELECT COUNT(*) FROM functions f WHERE f.document_id = d.id) AS functions
         FROM documents d WHERE hash IS NOT NULL AND relative_path NOT LIKE '%.json'
        ORDER BY relative_path`,
  );
}

function repeatedFunctions(db: ScipDatabase): FunctionRow[] {
  return functionsWhere(
    db,
    'f.shape_hash IN (SELECT shape_hash FROM functions WHERE tokens >= ? GROUP BY shape_hash HAVING COUNT(*) > 1)',
    LEAST_COPIED_TOKENS,
  );
}
