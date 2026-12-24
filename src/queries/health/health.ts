import { groupBy } from '../../domain/group-by.js';
import type { ScipDatabase } from '../../storage/db.js';
import { projectImports } from '../../storage/file-imports.js';
import {
  complexityPoints,
  FUNCTION_TRAITS,
  functionsIn,
  functionsWhere,
  type FunctionRow,
} from '../../storage/function-rows.js';
import { loadCycles } from '../graph/cycles.js';
import { LEAST_COPIED_TOKENS, outermost } from './copies.js';
import { coverageOf, readCoverageRecord, type FunctionCoverage } from './coverage.js';
import { byImportance, type Finding } from './finding.js';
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
import { judgeSuppressions, type SuppressionDecision } from './suppressions.js';

export type { LeftOut, SourceSelection } from '../../analysis/source-roles.js';

export interface HealthOptions extends SourceSelection {
  /** A record of test coverage. Without one the report says nothing about untested code. */
  coverage?: string;
}

export interface HealthReport {
  files: number;
  functions: number;
  /** Files not looked at, by reason. */
  leftOut: Record<LeftOut, number>;
  findings: Finding[];
  /** Findings that follow from the code alone and that nobody accepted. */
  blocking: string[];
  suppressions: SuppressionDecision[];
}

/** What is wrong, risky or hard to follow in the TypeScript and JavaScript of a project. */
export function health(db: ScipDatabase, { coverage, ...selection }: HealthOptions = {}): HealthReport {
  const scope = new SourceScope(selection, db.config.architecture);
  const documents = engineDocuments(db);
  const files = documents.filter(({ path }) => scope.has(path));
  const covered = documents.filter(({ path }) => scope.covers(path)).map(({ path }) => path);
  const imports = projectImports(db).filter(
    ({ file, target }) => scope.covers(file) && (!target || scope.covers(target)),
  );
  const complex = functionsWhere(
    db,
    'f.cyclomatic > ? OR f.cognitive > ?',
    COMPLEXITY_LIMITS.cyclomatic,
    COMPLEXITY_LIMITS.cognitive,
  );
  const findings = [
    ...brokenImportFindings(imports),
    ...architectureFindings(covered, imports, db.config.architecture),
    ...loadCycles(imports).map(cycleFinding),
    ...complexityFindings(
      complex.filter(({ file }) => scope.has(file)),
      (row) => complexityPoints(db, row),
    ),
    ...riskFindings(
      coverage
        ? testedFunctions(
            db,
            files.map(({ path }) => path),
            coverage,
          )
        : [],
    ),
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
  const { decisions, accepted } = judgeSuppressions(db, findings);
  return {
    files: files.length,
    functions: files.reduce((sum, { functions }) => sum + functions, 0),
    leftOut: scope.leftOut,
    findings,
    blocking: findings.filter(({ id, evidence }) => evidence === 'derived' && !accepted.has(id)).map(({ id }) => id),
    suppressions: decisions,
  };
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

export function* testedFunctions(
  db: ScipDatabase,
  files: readonly string[],
  coverage: string,
): Generator<readonly [FunctionRow, FunctionCoverage]> {
  const { projectRoot } = db.config;
  const record = readCoverageRecord(projectRoot, coverage);
  const byFile = groupBy(functionsIn(db, files), ({ file }) => file);
  for (const [file, functions] of byFile) yield* coverageOf(projectRoot, file, functions, record);
}
