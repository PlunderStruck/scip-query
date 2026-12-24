import { sanitizeTerminalText, writeSerializedJson } from '../../platform/terminal-output.js';

export { writeSerializedJson };

/** Prints each string as one line, whatever a name in it holds. */
export function printLines(lines: readonly string[]): void {
  if (lines.length > 0)
    console.log(lines.map((line) => sanitizeTerminalText(line, { allowNewlines: false })).join('\n'));
}

/** The index counts lines from zero, and people count from one. */
export function displayLine(line: number): number {
  return line + 1;
}

/** `12-40`, or `12` for a single line. */
export function displayRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `${displayLine(startLine)}` : `${displayLine(startLine)}-${displayLine(endLine)}`;
}

/** `src/a.ts:12-40` */
export function displayPathRange(relativePath: string, startLine: number, endLine: number): string {
  return `${relativePath}:${displayRange(startLine, endLine)}`;
}

/** Puts an empty line between the parts of an answer that have something to say. */
export const sections = (...parts: readonly (readonly string[])[]): string[] =>
  parts.filter((part) => part.length > 0).flatMap((part, index) => (index === 0 ? part : ['', ...part]));

/** A title with rows below it, or nothing without rows. */
export const titled = (title: string, rows: readonly string[]): string[] => (rows.length > 0 ? [title, ...rows] : []);
