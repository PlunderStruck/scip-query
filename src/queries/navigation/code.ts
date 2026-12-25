/** The source of what somebody names: a declaration, what runs under a text, lines of a file, or a file. */
import { getSourceLines, splitSearchableSourceLines, getSourceText } from '../../source/source-text.js';
import { projectFileExists } from '../../source/project-file-boundary.js';
import type { ScipDatabase } from '../../storage/db.js';
import { projectPaths } from '../../storage/scip-documents.js';
import { innerFunctions, resolvePlace } from '../../symbols/place-lookup.js';

export interface SourceCode {
  /** What was asked for. */
  asked: string;
  /** Null for lines of a file, a whole file, and code that only a text such as `router.post('/pay')` names. */
  symbol: string | null;
  name: string;
  file: string;
  /** Zero-based. A comment right above a declaration belongs to it. */
  startLine: number;
  endLine: number;
  source: string;
}

export interface CodeResult {
  sources: SourceCode[];
  /** What fits nothing in the index. */
  missing: string[];
}

export function code(db: ScipDatabase, asked: readonly string[]): CodeResult {
  const found = asked.map((one) => linesAsked(db, one) ?? declared(db, one));
  return {
    sources: found.flatMap((one) => one ?? []),
    missing: asked.filter((_, index) => !found[index]),
  };
}

/** `src/a.ts:10-20`, in any file of the project. */
function linesAsked(db: ScipDatabase, asked: string): SourceCode | null {
  const [, file, from, to] = /^(.+):(\d+)-(\d+)$/.exec(asked) ?? [];
  if (!file) return null;
  const [startLine, endLine] = [Number(from) - 1, Number(to) - 1];
  if (startLine < 0 || endLine < startLine)
    throw new RangeError(`'${asked}' names no lines: they count from 1 upwards.`);
  const paths = projectPaths(db, file);
  const there = paths.find((path) => projectFileExists(db.config.projectRoot, path)) ?? paths.at(-1)!;
  return cut(db, { asked, symbol: null, name: asked, file: there, startLine, endLine });
}

function declared(db: ScipDatabase, asked: string): SourceCode | null {
  const place = resolvePlace(db, asked);
  if (!place) return null;
  const { file, name, symbol, startLine, endLine, kind } = place;
  const inner = innerFunctions(db, asked).find(
    (one) => one.file === file && one.startLine !== startLine && one.symbolId !== symbol?.symbolId,
  );
  if (inner) return cut(db, { asked, symbol: null, ...inner });
  if (kind === 'file') return cut(db, { asked, symbol: null, name: file, file, startLine: 0, endLine });
  return cut(db, {
    ...{ asked, symbol: symbol?.symbol ?? null, name, file, endLine },
    startLine: commentAbove(getSourceLines(db, file), startLine),
  });
}

function cut(db: ScipDatabase, wanted: Omit<SourceCode, 'source'>): SourceCode | null {
  const lines = splitSearchableSourceLines(getSourceText(db, wanted.file));
  const endLine = Math.min(wanted.endLine, lines.length - 1);
  if (wanted.startLine > endLine) return null;
  return { ...wanted, endLine, source: lines.slice(wanted.startLine, endLine + 1).join('\n') };
}

/** Where the comment that ends on the line before begins, or else the line itself. */
function commentAbove(lines: readonly string[], line: number): number {
  let start = line;
  while (/^\s*\/\//.test(lines[start - 1] ?? '')) start--;
  if (start < line || !/\*\/\s*$/.test(lines[line - 1] ?? '')) return start;
  for (let at = line - 1; at >= 0; at--) if (/^\s*\/\*/.test(lines[at]!)) return at;
  return line;
}
