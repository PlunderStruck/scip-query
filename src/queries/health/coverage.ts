import { readFileSync, realpathSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { groupBy } from '../../domain/group-by.js';
import { isRecordObject } from '../../domain/record-validation.js';
import type { ScipDatabase } from '../../storage/db.js';
import { functionsIn, type FunctionRow } from '../../storage/function-rows.js';

/** How much of a function the tests ran. */
export interface FunctionCoverage {
  coveredLines: number;
  measuredLines: number;
  /** cyclomatic² × (share of lines missed)³ + cyclomatic */
  crap: number;
}

/** What a coverage report says about the files that were asked about. */
export interface CoverageUse {
  /** Functions with a line that the tests could run. */
  measuredFunctions: number;
  /** Files with functions that changed after the tests ran, so their lines may have moved. */
  outdated: string[];
  /** Files with functions that the report does not name: no test loaded them, or they were left out. */
  unmeasured: string[];
}

/** Coverage of one file in Istanbul's format, which vitest, jest, nyc and c8 write as `coverage-final.json`. */
interface FileCoverage {
  statementMap: Record<string, { start: { line: number; column: number } }>;
  s: Record<string, number>;
}

/** How well tests cover the functions of some files, from a `coverage-final.json`. */
export function functionCoverage(
  db: ScipDatabase,
  files: readonly string[],
  report: string,
): { rows: [FunctionRow, FunctionCoverage][]; use: CoverageUse } {
  const { projectRoot } = db.config;
  const place = resolve(projectRoot, report);
  const recordedAt = statSync(place).mtimeMs;
  const byFile = coverageByFile(projectRoot, place, report);
  const rows: [FunctionRow, FunctionCoverage][] = [];
  const use: CoverageUse = { measuredFunctions: 0, outdated: [], unmeasured: [] };
  for (const [file, functions] of groupBy(functionsIn(db, files), (row) => row.file)) {
    const coverage = byFile.get(file);
    if (!coverage) use.unmeasured.push(file);
    else if (statSync(resolve(projectRoot, file)).mtimeMs > recordedAt) use.outdated.push(file);
    else rows.push(...measured(functions, coverage));
  }
  use.measuredFunctions = rows.length;
  return { rows, use };
}

function coverageByFile(projectRoot: string, place: string, report: string): Map<string, FileCoverage> {
  const wrong = (): Error =>
    new Error(`${report} is not a coverage report in Istanbul's format. Test runners call it coverage-final.json.`);
  let content: unknown;
  try {
    content = JSON.parse(readFileSync(place, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw wrong();
    throw error;
  }
  if (!isRecordObject(content)) throw wrong();
  const roots = [...new Set([projectRoot, realpathSync(projectRoot)])];
  const byFile = new Map<string, FileCoverage>();
  for (const [path, coverage] of Object.entries(content)) {
    if (!isFileCoverage(coverage)) throw wrong();
    for (const root of roots) byFile.set(relative(root, resolve(root, path)).split(sep).join('/'), coverage);
  }
  return byFile;
}

const isFileCoverage = (value: unknown): value is FileCoverage =>
  isRecordObject(value) &&
  isRecordObject(value['s']) &&
  isRecordObject(value['statementMap']) &&
  Object.values(value['statementMap']).every(
    (statement) =>
      isRecordObject(statement) && isRecordObject(statement['start']) && typeof statement['start']['line'] === 'number',
  );

/** Lines of a function inside another count for the inner one only. */
function measured(
  functions: readonly FunctionRow[],
  { statementMap, s }: FileCoverage,
): [FunctionRow, FunctionCoverage][] {
  const lines = new Map<FunctionRow, Map<number, boolean>>(functions.map((row) => [row, new Map()]));
  for (const [id, { start }] of Object.entries(statementMap)) {
    const owner = innermost(functions, start.line - 1, start.column);
    const ofOwner = owner && lines.get(owner)!;
    if (ofOwner) ofOwner.set(start.line, ofOwner.get(start.line) === true || s[id]! > 0);
  }
  return functions.flatMap((row) => {
    const ran = [...lines.get(row)!.values()];
    if (ran.length === 0) return [];
    const coveredLines = ran.filter(Boolean).length;
    // Whole numbers up to the division, so a function exactly at the limit is at the limit.
    const crap = (row.cyclomatic ** 2 * (ran.length - coveredLines) ** 3) / ran.length ** 3 + row.cyclomatic;
    return [[row, { coveredLines, measuredLines: ran.length, crap }]];
  });
}

/** Outer functions come before those inside them, so the last that contains a place is the innermost. */
const innermost = (functions: readonly FunctionRow[], line: number, column: number): FunctionRow | undefined =>
  functions.findLast(
    (row) =>
      (row.startLine < line || (row.startLine === line && row.startColumn <= column)) &&
      (line < row.endLine || (line === row.endLine && column < row.endColumn)),
  );
