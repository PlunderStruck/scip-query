import type { ChangedLineRange } from '../internal/change-analysis-types.js';
export type { ChangedLineRange };
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { ScipDatabase } from '../../storage/db.js';
import type { IndexedDefinition } from '../../domain/types.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { referencingFiles } from '../../symbols/references/symbol-references.js';
import { isCallableSymbol, isModuleLikeSymbol, nameInFile } from '../../symbols/symbol-parser.js';
import { createBaseContentReader } from './base-content.js';
import { rangesByFile } from '../internal/diff-ranges.js';
import { resolveGitCommit } from '../../platform/git-worktree.js';
import { readProjectFileText } from '../../platform/project-files.js';

export interface DiffImpactResult {
  changedFiles: string[];
  /** Changed paths omitted from symbol analysis because they are absent or excluded from this index. */
  unindexedChangedFiles: string[];
  changedSymbols: Array<{
    symbol: string;
    shortName: string;
    file: string;
    startLine: number;
    endLine: number;
    fanIn: number;
  }>;
  /** Unchanged files that use a changed symbol, with the names they use. */
  affectedConsumers: { file: string; symbols: string[] }[];
  /** Changed lines that belong to no declaration, such as imports and comments between them. */
  outsideSymbols: ChangedLineRange[];
  summary: {
    totalChangedFiles: number;
    totalChangedSymbols: number;
    totalAffectedFiles: number;
    note?: string;
  };
}

type ChangedSymbol = DiffImpactResult['changedSymbols'][number];

export interface DiffImpactPlan {
  changedFileLines: string[];
  changedFiles: string[];
  changedRanges: ChangedLineRange[];
  renamedFiles: RenamedFile[];
  note?: string;
}

interface GitDiffSnapshot {
  changedFileLines: string[];
  changedRanges: ChangedLineRange[];
  renamedFiles: RenamedFile[];
  deletedFiles: string[];
}

/** Plan note when git itself failed (not a repo, bad ref) — vs an empty diff. */
export const GIT_DIFF_UNAVAILABLE_NOTE = 'Unable to compute git diff.';

export interface RenamedFile {
  from: string;
  to: string;
  similarity: number;
}

/**
 * What a git diff changed and which other files use it. Compares the working
 * tree with `base`, which is HEAD unless given.
 */
export function diffImpact(db: ScipDatabase, opts: { base?: string } = {}): DiffImpactResult {
  const plan = diffImpactPlan(db, opts);
  const candidates = plan.changedFiles.flatMap((file) => getDefinitionsForFile(db, file)).filter(isDiffImpactCandidate);
  const ranges = rangesByFile(plan.changedRanges);
  const definitions = candidates
    .filter((definition) => definitionTouchesChangedRange(definition, ranges))
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath) || left.startLine - right.startLine);
  const users = referencingFiles(db, definitions);
  const changedFiles = new Set(plan.changedFiles);
  const consumers = new Map<string, string[]>();
  const changedSymbols: ChangedSymbol[] = [];
  for (const definition of definitions) {
    const files = users.get(definition.symbolId) ?? new Set<string>();
    if (!isReported(definition, files.size)) continue;
    const { symbol, relativePath, startLine, endLine } = definition;
    changedSymbols.push({
      symbol,
      shortName: nameInFile(symbol),
      file: relativePath,
      startLine,
      endLine,
      fanIn: files.size,
    });
    for (const file of files)
      if (!changedFiles.has(file)) consumers.set(file, [...(consumers.get(file) ?? []), nameInFile(symbol)]);
  }
  const affectedConsumers = [...consumers]
    .map(([file, symbols]) => ({ file, symbols }))
    .sort((left, right) => right.symbols.length - left.symbols.length || left.file.localeCompare(right.file));
  const unindexedChangedFiles = plan.changedFileLines.filter((file) => !changedFiles.has(file));
  return {
    changedFiles: plan.changedFiles,
    unindexedChangedFiles,
    changedSymbols,
    affectedConsumers,
    outsideSymbols: plan.changedRanges.filter(
      (range) =>
        !definitions.some((definition) => definition.relativePath === range.file && touches(definition, range)),
    ),
    summary: {
      totalChangedFiles: plan.changedFileLines.length,
      totalChangedSymbols: changedSymbols.length,
      totalAffectedFiles: affectedConsumers.length,
      ...(plan.note ? { note: plan.note } : {}),
    },
  };
}

export function diffImpactPlan(db: ScipDatabase, opts: { base?: string } = {}): DiffImpactPlan {
  const { base = 'HEAD' } = opts;
  try {
    const resolvedBase = resolveGitCommit(db.config.projectRoot, base);
    const snapshot = getGitDiffSnapshot(db.config.projectRoot, resolvedBase);
    const changedFileLines = snapshot.changedFileLines;
    const changedFiles = indexedChangedFiles(db, changedFileLines);
    const changedRanges = indexedChangedRanges(db, snapshot.changedRanges);
    return {
      changedFileLines,
      changedFiles,
      changedRanges,
      renamedFiles: detectRenamedFiles(db.config.projectRoot, resolvedBase, changedFiles, snapshot),
      note: changedFileLines.length === 0 ? 'No changed files found.' : undefined,
    };
  } catch {
    return {
      changedFileLines: [],
      changedFiles: [],
      changedRanges: [],
      renamedFiles: [],
      note: GIT_DIFF_UNAVAILABLE_NOTE,
    };
  }
}

function getGitDiffSnapshot(projectRoot: string, base: string): GitDiffSnapshot {
  const diffNames = execFileSync('git', ['diff', '--relative', '-z', '--name-status', '--find-renames', base, '--'], {
    encoding: 'utf-8',
    cwd: projectRoot,
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const untracked = execFileSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
    encoding: 'utf-8',
    cwd: projectRoot,
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const diff = execFileSync('git', ['diff', '--relative', '--unified=0', base, '--'], {
    encoding: 'utf-8',
    cwd: projectRoot,
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const nameStatuses = parseGitNameStatuses(diffNames);
  return {
    changedFileLines: [...new Set([...nameStatuses.changedFiles, ...untracked.split('\0').filter(Boolean)])],
    changedRanges: parseChangedLineRanges(diff),
    renamedFiles: nameStatuses.renamedFiles,
    deletedFiles: nameStatuses.deletedFiles,
  };
}

function detectRenamedFiles(
  projectRoot: string,
  base: string,
  changedFiles: readonly string[],
  snapshot: GitDiffSnapshot,
): RenamedFile[] {
  if (changedFiles.length === 0) return [];

  const renamed = new Map<string, RenamedFile>();
  const claimedSources = new Set<string>();
  collectSnapshotRenames(snapshot, changedFiles, renamed, claimedSources);

  const deletedFiles = snapshot.deletedFiles;
  if (deletedFiles.length === 0) {
    return [...renamed.values()].sort((left, right) => left.to.localeCompare(right.to));
  }

  const changedNames = new Set(changedFiles.map((file) => basename(file)));
  const baseContentAt = createBaseContentReader({
    projectRoot,
    base,
    preloadPaths: deletedFiles.filter((file) => changedNames.has(basename(file))),
  });
  for (const to of changedFiles) {
    if (renamed.has(to) || !existsSync(`${projectRoot}/${to}`)) continue;
    const candidates = deletedFiles
      .filter((from) => !claimedSources.has(from))
      .filter((from) => basename(from) === basename(to));
    if (candidates.length === 0) continue;

    const current = readProjectFileText(projectRoot, to);
    const best = candidates
      .map((from) => {
        const before = baseContentAt(from);
        if (before.state === 'unavailable') throw new Error(`Cannot read ${from} at ${base}: ${before.reason}`);
        return {
          from,
          to,
          similarity: sourceMoveSimilarity(before.state === 'present' ? before.content : '', current),
        };
      })
      .sort((left, right) => right.similarity - left.similarity)[0];

    if (best && best.similarity >= 0.45) {
      renamed.set(to, best);
      claimedSources.add(best.from);
    }
  }

  return [...renamed.values()].sort((left, right) => left.to.localeCompare(right.to));
}

function parseGitNameStatuses(chunk: string): {
  changedFiles: string[];
  renamedFiles: RenamedFile[];
  deletedFiles: string[];
} {
  const changedFiles = new Set<string>();
  const renamedFiles = new Map<string, RenamedFile>();
  const deletedFiles = new Set<string>();
  const fields = chunk.split('\0');
  for (let i = 0; i < fields.length; ) {
    const status = fields[i++];
    const firstPath = fields[i++];
    if (!status || !firstPath) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const secondPath = fields[i++];
      if (!secondPath) throw new Error('Incomplete Git rename/copy record.');
      changedFiles.add(secondPath);
      if (status.startsWith('R'))
        renamedFiles.set(secondPath, {
          from: firstPath,
          to: secondPath,
          similarity: Number(status.slice(1)) / 100,
        });
      continue;
    }
    changedFiles.add(firstPath);
    if (status.startsWith('D')) deletedFiles.add(firstPath);
  }
  return {
    changedFiles: [...changedFiles],
    renamedFiles: [...renamedFiles.values()],
    deletedFiles: [...deletedFiles],
  };
}

function sourceMoveSimilarity(left: string, right: string): number {
  const leftTokens = new Set(sourceMoveTokens(left));
  const rightTokens = new Set(sourceMoveTokens(right));
  if (leftTokens.size === 0 && rightTokens.size === 0) return 1;
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
  let shared = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) shared += 1;
  }
  return (2 * shared) / (leftTokens.size + rightTokens.size);
}

function sourceMoveTokens(text: string): string[] {
  return text.match(/[A-Za-z_$][\w$]*|[{}()[\].,]/g) ?? [];
}

function indexedChangedFiles(db: ScipDatabase, changedFileLines: readonly string[]): string[] {
  const resolver = indexedDocumentResolver(db);
  const changedFiles: string[] = [];
  for (const file of changedFileLines) {
    const relativePath = resolver(file);
    if (relativePath) {
      changedFiles.push(relativePath);
    }
  }
  return changedFiles;
}

function indexedChangedRanges(db: ScipDatabase, changedRanges: readonly ChangedLineRange[]): ChangedLineRange[] {
  const resolver = indexedDocumentResolver(db);
  const ranges: ChangedLineRange[] = [];
  for (const range of changedRanges) {
    const relativePath = resolver(range.file);
    if (relativePath) {
      ranges.push({ ...range, file: relativePath });
    }
  }
  return dedupeRanges(ranges);
}

function indexedDocumentResolver(db: ScipDatabase): (file: string) => string | null {
  const docs = db
    .all<{ relative_path: string }>(
      `SELECT relative_path FROM documents
     ORDER BY id`,
    )
    .map((doc) => doc.relative_path);
  const exact = new Map(docs.map((path) => [path, path]));
  return (file: string) => {
    const normalized = file.replace(/\\/g, '/');
    const exactMatch = exact.get(normalized);
    if (exactMatch) return exactMatch;
    return null;
  };
}

function parseChangedLineRanges(diff: string): ChangedLineRange[] {
  const ranges: ChangedLineRange[] = [];
  let currentFile: string | null = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      currentFile = normalizeDiffPath(line.slice(4).trim());
      continue;
    }
    if (!currentFile || !line.startsWith('@@ ')) continue;
    const match = /@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    const start = Math.max(0, Number(match[1]) - 1);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    ranges.push({
      file: currentFile,
      startLine: start,
      endLine: Math.max(start, start + Math.max(count, 1) - 1),
    });
  }
  return ranges;
}

function normalizeDiffPath(path: string): string | null {
  path = decodeGitQuotedPath(path);
  if (path === '/dev/null') return null;
  if (path.startsWith('a/') || path.startsWith('b/')) return path.slice(2);
  return path;
}

function decodeGitQuotedPath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const escapedBytes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34 };
  escapedBytes[String.fromCharCode(92)] = 92;
  const content = path.slice(1, -1);
  const bytes: number[] = [];
  for (let index = 0; index < content.length; ) {
    if (content.charCodeAt(index) !== 92) {
      const point = String.fromCodePoint(content.codePointAt(index)!);
      bytes.push(...Buffer.from(point));
      index += point.length;
      continue;
    }
    index += 1;
    const octal = /^[0-7]{1,3}/u.exec(content.slice(index))?.[0];
    if (octal) {
      bytes.push(Number.parseInt(octal, 8));
      index += octal.length;
      continue;
    }
    const byte = escapedBytes[content[index++]!];
    if (byte === undefined) throw new Error('Unsupported escape in Git quoted path.');
    bytes.push(byte);
  }
  return Buffer.from(bytes).toString('utf8');
}

function dedupeRanges(ranges: readonly ChangedLineRange[]): ChangedLineRange[] {
  const seen = new Set<string>();
  const unique: ChangedLineRange[] = [];
  for (const range of ranges) {
    const key = `${range.file}:${range.startLine}:${range.endLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(range);
  }
  return unique;
}

function definitionTouchesChangedRange(
  definition: IndexedDefinition,
  changedRanges: ReadonlyMap<string, readonly ChangedLineRange[]>,
): boolean {
  const ranges = changedRanges.get(definition.relativePath);
  if (!ranges || ranges.length === 0) return true;
  return ranges.some((range) => touches(definition, range));
}

const touches = (one: Omit<ChangedLineRange, 'file'>, other: ChangedLineRange): boolean =>
  one.startLine <= other.endLine && other.startLine <= one.endLine;

function isDiffImpactCandidate(definition: IndexedDefinition): boolean {
  if (isModuleLikeSymbol(definition.symbol)) return false;
  if (definition.parentTypeName !== null && !isCallableSymbol(definition.symbol)) return false;
  return true;
}

function isReported(definition: IndexedDefinition, fanIn: number): boolean {
  if (isCallableSymbol(definition.symbol)) return true;
  if (definition.isTypeLike) return true;
  return definition.parentTypeName === null && fanIn > 0;
}

function collectSnapshotRenames(
  snapshot: GitDiffSnapshot,
  changedFiles: readonly string[],
  renamed: Map<string, RenamedFile>,
  claimedSources: Set<string>,
): void {
  for (const rename of snapshot.renamedFiles) {
    if (!changedFiles.includes(rename.to)) continue;
    renamed.set(rename.to, rename);
    claimedSources.add(rename.from);
  }
}
