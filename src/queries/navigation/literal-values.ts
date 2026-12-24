import { getSourceLines } from '../../source/primitives/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import { chunkOccurrences, documentChunks } from '../../storage/scip-occurrences.js';
import { getDefinitionsForSymbols } from '../../symbols/definition-catalog.js';
import { nameInFile } from '../../symbols/symbol-parser.js';

const MOST_VALUES = 12;
const LONGEST_LINE = 280;

interface SourceSpan {
  relativePath: string;
  startLine: number;
  endLine: number;
}

/** A constant whose value is written out where it is declared. */
export interface LiteralValue extends SourceSpan {
  name: string;
  source: string;
}

/** Constants the given source uses and does not show, such as limits and flags kept in another file. */
export function literalValues(db: ScipDatabase, spans: readonly SourceSpan[]): LiteralValue[] {
  const used = new Set(spans.flatMap((span) => symbolsIn(db, span)));
  const values = new Map<string, LiteralValue>();
  for (const { symbol, relativePath, startLine, endLine } of getDefinitionsForSymbols(db, [...used])) {
    if (startLine !== endLine || spans.some((span) => covers(span, relativePath, startLine))) continue;
    const source = getSourceLines(db, relativePath)[startLine]?.trim() ?? '';
    if (source.length > LONGEST_LINE || !holdsLiteral(source)) continue;
    values.set(symbol, { name: nameInFile(symbol), relativePath, startLine, endLine, source });
  }
  return [...values.values()]
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath) || left.startLine - right.startLine)
    .slice(0, MOST_VALUES);
}

function symbolsIn(db: ScipDatabase, { relativePath, startLine, endLine }: SourceSpan): string[] {
  const document = db.get<{ id: number }>('SELECT id FROM documents WHERE relative_path = ?', relativePath);
  if (!document) return [];
  const chunks = documentChunks(db, document.id, startLine, endLine).map(({ chunkId }) => chunkId);
  return [...chunkOccurrences(db, chunks).values()].flatMap((occurrences) =>
    (occurrences ?? [])
      .filter(({ definition, startLine: line }) => !definition && line >= startLine && line <= endLine)
      .map(({ symbol }) => symbol),
  );
}

const covers = (span: SourceSpan, path: string, line: number): boolean =>
  span.relativePath === path && span.startLine <= line && span.endLine >= line;

const WORD = /[A-Za-z_]\w*/g;
const LITERAL_WORDS: ReadonlySet<string> = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'None',
  'True',
  'False',
  'nil',
]);

/** Whether what follows the equals sign is made of strings, numbers and brackets alone. */
function holdsLiteral(source: string): boolean {
  const [, initializer] = /=(?!>)\s*(.+)$/.exec(source) ?? [];
  if (initializer === undefined || initializer.includes('${')) return false;
  const words = initializer
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '')
    .replace(/(?:\/\/|#).*$/, '')
    .replace(
      /\bas const\b|\b(?:0[xX][\dA-Fa-f_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?\b/g,
      '',
    )
    .match(WORD);
  return (words ?? []).every((word) => LITERAL_WORDS.has(word));
}
