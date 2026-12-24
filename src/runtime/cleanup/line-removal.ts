/** Takes declarations out of Rust, Python and other source by lines. */

/** Source without the given lines, zero-based and both ends included, and without the comments that belong to them. */
export function withoutLines(content: string, ranges: ReadonlyArray<{ startLine: number; endLine: number }>): string {
  const lines = content.split('\n');
  const remove = new Set<number>();
  for (const { startLine, endLine } of ranges)
    for (let line = withLeadingLines(lines, startLine); line <= endLine; line++) remove.add(line);
  return lines.filter((_line, index) => !remove.has(index)).join('\n');
}

/** Doc comments, attributes and decorators above a declaration say nothing without it, and in Rust do not even compile. */
function withLeadingLines(lines: readonly string[], start: number): number {
  let line = start;
  while (line > 0 && /^\s*(?:\/\/\/|\/\/!|#\[|#!\[|\/\*\*|\*|@\w)/.test(lines[line - 1]!)) line--;
  return line;
}
