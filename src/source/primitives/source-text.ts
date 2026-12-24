/** Source files as they are now, read once per command. */
import type { ScipDatabase } from '../../storage/db.js';
import { isMissingProjectFileError, readProjectFileText } from '../../platform/project-files.js';
import { createPerDbCache } from '../../storage/per-db-cache.js';

const SOURCE_TEXTS = createPerDbCache<string, string>(256);
const SOURCE_LINES = createPerDbCache<string, readonly string[]>(256);

/** Empty for a file that is gone. */
export function getSourceText(db: ScipDatabase, relativePath: string): string {
  return SOURCE_TEXTS.get(db, relativePath, () => readSourceTextUncached(db, relativePath));
}

/** The same, for passes over many files that need each only once. */
export function readSourceTextUncached(db: ScipDatabase, relativePath: string): string {
  try {
    return readProjectFileText(db.config.projectRoot, relativePath, { inputKind: 'indexed source file' });
  } catch (error) {
    if (isMissingProjectFileError(error)) return '';
    throw error;
  }
}

/** Split source text into lines without a trailing empty line from a final newline. */
export function splitSearchableSourceLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines;
}

export function getSourceLines(db: ScipDatabase, relativePath: string): readonly string[] {
  return SOURCE_LINES.get(db, relativePath, () => {
    const source = getSourceText(db, relativePath);
    return source ? source.split('\n') : [];
  });
}

const SUPPRESS_COMMENT_RE = /^\s*(?:\/\/|#|\/\*+|\*)\s*scip-query[\s:-]*ignore(?:[\s:-]+([a-z][\w-]*))?(?![\w-])/i;

export function suppressionCommentCategory(line: string): string | null {
  const match = SUPPRESS_COMMENT_RE.exec(line);
  if (!match) return null;
  return match[1]?.toLowerCase() ?? '';
}

export function hasSuppressionCommentCategory(
  db: ScipDatabase,
  relativePath: string,
  startLine: number,
  category: string,
): boolean {
  const expected = canonicalSuppressionCategory(category);
  return suppressionCommentsBeforeDefinition(db, relativePath, startLine).some(
    (candidate) => candidate === '' || canonicalSuppressionCategory(candidate) === expected,
  );
}

function canonicalSuppressionCategory(category: string): string {
  const lower = category.toLowerCase();
  if (lower === 'dead-code' || lower === 'stale') return 'dead';
  if (lower === 'wrapper') return 'passthrough';
  return lower;
}

function suppressionCommentsBeforeDefinition(db: ScipDatabase, relativePath: string, startLine: number): string[] {
  if (startLine <= 0) return [];
  const lines = getSourceLines(db, relativePath);
  if (lines.length === 0) return [];
  const categories: string[] = [];
  // Walk upward through contiguous comment / blank / decorator lines so a
  // suppression comment placed two lines above (with a JSDoc in between, etc.)
  // still counts.
  for (let i = startLine - 1; i >= 0 && i >= startLine - 5; i -= 1) {
    const line = (lines[i] ?? '').trim();
    if (line === '') continue;
    const category = suppressionCommentCategory(line);
    if (category !== null) {
      categories.push(category);
      continue;
    }
    // Stop scanning once we hit a non-comment, non-decorator line.
    if (!isCleanupCommentContinuation(line)) {
      return categories;
    }
  }
  return categories;
}

function isCleanupCommentContinuation(line: string): boolean {
  return ['//', '*', '/*', '@', '#'].some((prefix) => line.startsWith(prefix));
}
