import type { SymbolMatch } from '../../domain/types.js';
import type { ScipDatabase } from '../../storage/db.js';
import { functionsIn, isUnnamed, type FunctionRow } from '../../storage/function-rows.js';
import { getSourceLines } from '../../source/primitives/source-text.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { resolveSymbol } from '../../symbols/symbol-lookup.js';
import { nameInFile } from '../../symbols/symbol-parser.js';
import { resolveTarget } from '../internal/file-resolution.js';
import { alikeness, closestCopies, copyGroups, NEAR_COPY, type Copy, type CopyGroup } from './copies.js';
import { callsOf, functionsWithSameCalls, type SharedCalls } from './shared-calls.js';
import { SourceScope, type SourceSelection } from '../../analysis/source-roles.js';

export interface SimilarOptions extends SourceSelection {
  /** How much alike two functions have to be, from 0 to 1. */
  least?: number;
}

/** Near-copies anywhere in the project, those that repeat most code first. */
export function nearCopies(db: ScipDatabase, { least = NEAR_COPY, ...selection }: SimilarOptions = {}): CopyGroup[] {
  const scope = new SourceScope(selection, db.config.architecture);
  return copyGroups(db, (file) => scope.covers(file), least).filter(({ first, copies }) =>
    [first, ...copies.map(({ row }) => row)].some(({ file }) => scope.has(file)),
  );
}

/** What resembles one function. */
export interface Resemblance {
  name: string;
  file: string;
  startLine: number;
  endLine: number;
  /** Functions written much the same way. Only TypeScript and JavaScript are compared like that. */
  copies: Copy[];
  /** Functions that call the same things, however they are written. */
  sameCalls: SharedCalls[];
}

/** Functions this much alike do comparable things, though they are not copies. */
const RESEMBLES = 0.65;
/** Of a whole file, functions with fewer tokens are not looked up. */
const LEAST_IN_FILE = 30;

/** The functions a symbol or file stands for, each with those that resemble it. Null when nothing has that name. */
export function similarTo(
  db: ScipDatabase,
  target: string,
  { least = RESEMBLES, ...selection }: SimilarOptions = {},
): Resemblance[] | null {
  const meant = resolveTarget(db, target);
  if (!meant) return null;
  const symbol = 'symbol' in meant ? meant.symbol : null;
  const rows =
    'files' in meant
      ? functionsIn(db, meant.files).filter((row) => row.tokens >= LEAST_IN_FILE && !isUnnamed(row))
      : functionsOf(db, meant.symbol);
  const scope = new SourceScope(selection, db.config.architecture);
  const inScope = (path: string): boolean => scope.has(path);
  const copies = closestCopies(db, rows, inScope, least);
  const found = rows.map((row, at): Resemblance => {
    const declared = declarationOf(db, row);
    return {
      name: row.name,
      file: row.file,
      startLine: row.startLine,
      endLine: row.endLine,
      copies: copies[at]!,
      sameCalls: declared ? functionsWithSameCalls(db, declared, inScope) : [],
    };
  });
  if (found.length > 0 || !symbol) return found;
  return [
    {
      name: nameInFile(symbol.symbol),
      file: symbol.relativePath,
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      copies: [],
      sameCalls: functionsWithSameCalls(db, symbol, inScope),
    },
  ];
}

/** Two functions side by side. */
export interface Comparison {
  functions: [ComparedFunction, ComparedFunction];
  /** Null when one of them is not a TypeScript or JavaScript function. */
  alike: number | null;
  /** Things both call. */
  bothCall: string[];
  /** Lines of both, those they share once. */
  lines: ComparedLine[];
}

export interface ComparedFunction {
  name: string;
  file: string;
  startLine: number;
  endLine: number;
  /** Things only this one calls. */
  alone: string[];
}

export interface ComparedLine {
  in: 'both' | 'first' | 'second';
  text: string;
}

export function compareFunctions(db: ScipDatabase, first: string, second: string): Comparison | null {
  const symbols = [first, second].map((pattern) => resolveSymbol(db, pattern).match);
  const [one, other] = symbols;
  if (!one || !other) return null;
  const rows = [functionsOf(db, one), functionsOf(db, other)];
  const alike =
    rows[0]!.length === 1 && rows[1]!.length === 1 ? alikeness(db, [[rows[0]![0]!, rows[1]![0]!]])[0]! : null;
  const [calls, otherCalls] = [callsOf(db, one), callsOf(db, other)];
  const compared = (symbol: SymbolMatch, own: Set<string>, theirs: Set<string>): ComparedFunction => ({
    name: nameInFile(symbol.symbol),
    file: symbol.relativePath,
    startLine: symbol.startLine,
    endLine: symbol.endLine,
    alone: [...own].filter((call) => !theirs.has(call)),
  });
  return {
    functions: [compared(one, calls, otherCalls), compared(other, otherCalls, calls)],
    alike,
    bothCall: [...calls].filter((call) => otherCalls.has(call)),
    lines: comparedLines(sourceOf(db, one), sourceOf(db, other)),
  };
}

const sourceOf = (db: ScipDatabase, { relativePath, startLine, endLine }: SymbolMatch): string[] =>
  getSourceLines(db, relativePath).slice(startLine, endLine + 1);

/** The function a symbol names, or all those declared inside a class or object. */
function functionsOf(db: ScipDatabase, { relativePath, symbolId, startLine, endLine }: SymbolMatch): FunctionRow[] {
  const rows = functionsIn(db, [relativePath]);
  const own = rows.find((row) => row.symbolId === symbolId);
  if (own) return [own];
  return rows.filter((row) => row.startLine >= startLine && row.endLine <= endLine && !isUnnamed(row));
}

export function declarationOf(db: ScipDatabase, { file, symbolId }: FunctionRow): SymbolMatch | undefined {
  return symbolId === null
    ? undefined
    : getDefinitionsForFile(db, file).find((definition) => definition.symbolId === symbolId);
}

/** Aligns lines that differ at most in their indentation. */
function comparedLines(first: readonly string[], second: readonly string[]): ComparedLine[] {
  const [left, right] = [first, second].map((lines) => lines.map((line) => line.trim())) as [string[], string[]];
  const common = left.map(() => new Uint32Array(right.length + 1));
  common.push(new Uint32Array(right.length + 1));
  for (let at = left.length - 1; at >= 0; at--)
    for (let to = right.length - 1; to >= 0; to--)
      common[at]![to] =
        left[at] === right[to] ? common[at + 1]![to + 1]! + 1 : Math.max(common[at + 1]![to]!, common[at]![to + 1]!);
  const lines: ComparedLine[] = [];
  let [at, to] = [0, 0];
  while (at < left.length || to < right.length) {
    if (at < left.length && to < right.length && left[at] === right[to]) {
      lines.push({ in: 'both', text: first[at]! });
      at++;
      to++;
    } else if (to === right.length || (at < left.length && common[at + 1]![to]! >= common[at]![to + 1]!))
      lines.push({ in: 'first', text: first[at++]! });
    else lines.push({ in: 'second', text: second[to++]! });
  }
  return lines;
}
