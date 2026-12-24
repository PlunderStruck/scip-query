import type { SourceRange } from './document-layout.js';

const OPENING = '([{';
const CLOSING = ')]}';

/**
 * What a declaration covers when its indexer names it without saying: from its
 * line to where its brackets are closed and nothing below is indented deeper,
 * with the brace on the next line or the `end` that some languages write.
 */
export function declarationExtent(lines: readonly string[], [line, character]: SourceRange): SourceRange {
  const indent = indentOf(lines[line] ?? '');
  let depth = 0;
  let last = line;
  for (let at = line; at < lines.length; at++) {
    const code = withoutLiterals(lines[at]!);
    if (at > line && depth === 0 && code.trim() !== '') {
      const word = code.trimStart();
      if (/^end\b/.test(word)) return [line, character, at, lines[at]!.length];
      if (indentOf(code) <= indent && !word.startsWith('{')) break;
    }
    if (code.trim() !== '') last = at;
    for (let index = at === line ? character : 0; index < code.length; index++) {
      if (OPENING.includes(code[index]!)) depth++;
      else if (CLOSING.includes(code[index]!) && --depth < 0) return [line, character, at, index + 1];
      else if (depth === 0 && code[index] === ';') return [line, character, at, index + 1];
    }
  }
  return [line, character, last, lines[last]?.length ?? character];
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The line with its strings and `//` comment blanked, so that brackets in them do not count. */
export const withoutLiterals = (line: string): string =>
  line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/.*/g, (text) => ' '.repeat(text.length));
