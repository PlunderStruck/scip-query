import type { ScipDatabase } from './db.js';
import { SQLITE_PARAM_BATCH_SIZE } from './scip-mentions.js';

/**
 * A TypeScript or JavaScript function with a body, and what can be measured of
 * it. Small callbacks without a name have no row of their own. Lines and
 * columns count from zero.
 */
export interface FunctionRow {
  id: number;
  file: string;
  /** Where it is, such as `Store.load`. A callback is called after what it is passed to: `items.map()`. */
  name: string;
  symbolId: number | null;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  /** Bits of {@link FUNCTION_TRAITS}. */
  traits: number;
  cyclomatic: number;
  cognitive: number;
  /** Tokens in its body, without commas, semicolons and comments. */
  tokens: number;
  /** Hash of all its tokens. */
  whole: number;
  /** Hash of the tokens in its body. */
  body: number;
  /** The same with the names it declares itself numbered, so that renaming them changes nothing. */
  shape: number;
}

export const FUNCTION_TRAITS = {
  /** It contains JSX. */
  jsx: 1,
  /** Nobody gave it a name. */
  unnamed: 2,
  /** Its body is `{}`. */
  hollow: 4,
  /** All it does is throw. */
  throws: 8,
  /** All it does is return `null`, `undefined`, `false`, `0`, `''`, `[]` or `{}`. */
  blank: 16,
  /** It does nothing, throws or returns such a value, and says that it is still to be written. */
  unfinished: 32,
} as const;

export const isUnnamed = ({ traits }: FunctionRow): boolean => (traits & FUNCTION_TRAITS.unnamed) !== 0;

const COLUMNS = `f.id, d.relative_path AS file, f.name, f.symbol_id AS symbolId,
  f.start_line AS startLine, f.start_char AS startColumn, f.end_line AS endLine, f.end_char AS endColumn,
  f.traits, f.cyclomatic, f.cognitive, f.tokens, f.whole_hash AS whole, f.body_hash AS body, f.shape_hash AS shape`;

/** Functions that meet a condition on the columns of `functions f`. */
export function functionsWhere(db: ScipDatabase, condition: string, ...parameters: unknown[]): FunctionRow[] {
  return db.all<FunctionRow>(
    `SELECT ${COLUMNS} FROM functions f JOIN documents d ON d.id = f.document_id
      WHERE (${condition}) ORDER BY f.id`,
    ...parameters,
  );
}

export function functionsIn(db: ScipDatabase, files: readonly string[]): FunctionRow[] {
  const rows: FunctionRow[] = [];
  for (let offset = 0; offset < files.length; offset += SQLITE_PARAM_BATCH_SIZE) {
    const batch = files.slice(offset, offset + SQLITE_PARAM_BATCH_SIZE);
    rows.push(...functionsWhere(db, `d.relative_path IN (${batch.map(() => '?').join(',')})`, ...batch));
  }
  return rows;
}

/** A function long enough to be compared, with what decides which others it is compared with. */
export interface SketchedFunction extends FunctionRow {
  /**
   * For each of 32 bins the smallest hash of three neighbouring tokens that
   * falls in it. The more bins two functions agree on, the more they share.
   */
  sketch: Uint32Array;
}

export function sketchedFunctions(db: ScipDatabase, leastTokens: number, mostTokens: number): SketchedFunction[] {
  return db
    .all<FunctionRow & { bytes: Uint8Array }>(
      `SELECT ${COLUMNS}, f.sketch AS bytes FROM functions f JOIN documents d ON d.id = f.document_id
        WHERE f.tokens BETWEEN ? AND ? AND f.sketch IS NOT NULL ORDER BY f.id`,
      leastTokens,
      mostTokens,
    )
    .map(({ bytes, ...row }) => ({ ...row, sketch: new Uint32Array(Uint8Array.from(bytes).buffer) }));
}

const POINT_KINDS = [
  'if',
  'else if',
  'else',
  'loop',
  'catch',
  'conditional',
  'switch',
  'case',
  'logical operator',
  'labelled jump',
] as const;

/** One place that makes a function harder to follow, and by how much. */
export interface ComplexityPoint {
  line: number;
  column: number;
  kind: (typeof POINT_KINDS)[number];
  cognitive: number;
}

/** Only functions worth explaining have these: more than 10 paths, or a cognitive complexity above 15. */
export function complexityPoints(db: ScipDatabase, { id, startLine }: FunctionRow): ComplexityPoint[] {
  const row = db.get<{ points: Uint8Array | null }>('SELECT points FROM functions WHERE id = ?', id);
  const numbers = varints(row?.points ?? new Uint8Array());
  const points: ComplexityPoint[] = [];
  for (let at = 0; at < numbers.length; at += 4)
    points.push({
      line: startLine + numbers[at]!,
      column: numbers[at + 1]!,
      kind: POINT_KINDS[numbers[at + 2]!]!,
      cognitive: numbers[at + 3]!,
    });
  return points;
}

/** Big-endian groups of seven bits, all but the last with the high bit set. */
function varints(bytes: Uint8Array): number[] {
  const numbers: number[] = [];
  let value = 0;
  for (const byte of bytes) {
    value = value * 128 + (byte & 127);
    if (byte < 128) {
      numbers.push(value);
      value = 0;
    }
  }
  return numbers;
}
