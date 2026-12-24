import { createHash } from 'node:crypto';
import { isRecordObject } from '../../domain/record-validation.js';
import { readProjectFile } from '../../platform/project-files.js';
import type { FunctionRow } from '../../storage/function-rows.js';

/** How much of a function the tests ran. */
export type FunctionCoverage =
  | { status: 'unavailable'; reason: string }
  | {
      status: 'available';
      coveredLines: number;
      measuredLines: number;
      fraction: number;
      /** cyclomatic² × (1 − fraction)³ + cyclomatic */
      crap: number;
    };

/** What a test run recorded for each file, tied to the source it ran against. */
type CoverageRecord = Record<string, FileCoverage>;

interface FileCoverage {
  sourceHash?: unknown;
  coverage?: { statementMap?: Record<string, { start?: Position }>; s?: Record<string, number> };
}

interface Position {
  /** One-based. */
  line?: number;
  column?: number;
}

/** Reads what `record-review-coverage.mjs` wrote. */
export function readCoverageRecord(projectRoot: string, file: string): CoverageRecord {
  const record = JSON.parse(readProjectFile(projectRoot, file).toString('utf8')) as Record<string, unknown>;
  if (record['schemaVersion'] !== 1 || !isRecordObject(record['files']))
    throw new Error(`${file} is no coverage record. scripts/record-review-coverage.mjs writes one.`);
  return record['files'] as CoverageRecord;
}

/** Coverage of functions of one file. Lines of a function inside another count for the inner one only. */
export function coverageOf(
  projectRoot: string,
  file: string,
  functions: readonly FunctionRow[],
  record: CoverageRecord,
): Map<FunctionRow, FunctionCoverage> {
  const every = (reason: string): Map<FunctionRow, FunctionCoverage> =>
    new Map(functions.map((row) => [row, { status: 'unavailable', reason }]));
  const entry = record[file];
  if (!entry) return every('No test loaded this file.');
  const source = createHash('sha256').update(readProjectFile(projectRoot, file)).digest('hex');
  if (entry.sourceHash !== source) return every('The file changed after its coverage was recorded.');
  const { statementMap, s: counts } = entry.coverage ?? {};
  if (!isRecordObject(statementMap) || !isRecordObject(counts)) return every('Its coverage is malformed.');
  const lines = new Map<FunctionRow, Map<number, boolean>>(functions.map((row) => [row, new Map()]));
  for (const [id, { start }] of Object.entries(statementMap as Record<string, { start?: Position }>)) {
    const ran = (counts as Record<string, number>)[id];
    if (start?.line === undefined || start.column === undefined || ran === undefined)
      return every('Its coverage is malformed.');
    const owner = innermost(functions, start.line - 1, start.column);
    const measured = owner && lines.get(owner)!;
    if (measured) measured.set(start.line, measured.get(start.line) === true || ran > 0);
  }
  return new Map(functions.map((row) => [row, coverageFrom(row, [...lines.get(row)!.values()])]));
}

function coverageFrom({ cyclomatic }: FunctionRow, lines: readonly boolean[]): FunctionCoverage {
  if (lines.length === 0) return { status: 'unavailable', reason: 'It has no line that can be measured.' };
  const coveredLines = lines.filter(Boolean).length;
  const fraction = coveredLines / lines.length;
  return {
    status: 'available',
    coveredLines,
    measuredLines: lines.length,
    fraction,
    crap: Number((cyclomatic ** 2 * (1 - fraction) ** 3 + cyclomatic).toFixed(2)),
  };
}

/** Outer functions come before those inside them, so the last that contains a place is the innermost. */
const innermost = (functions: readonly FunctionRow[], line: number, column: number): FunctionRow | undefined =>
  [...functions]
    .reverse()
    .find(
      (row) =>
        (row.startLine < line || (row.startLine === line && row.startColumn <= column)) &&
        (line < row.endLine || (line === row.endLine && column < row.endColumn)),
    );
