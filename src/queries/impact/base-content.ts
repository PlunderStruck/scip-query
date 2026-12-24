import { execFileSync } from 'node:child_process';
import { normalizeSafeProjectRelativePath } from '../../domain/path-normalization.js';
import { resolveGitCommit } from '../../platform/git-worktree.js';

/** What a file held at a Git revision, keeping "it was not there" apart from "Git could not say". */
export type BaseContentResult =
  | { state: 'present'; content: string }
  | { state: 'absent' }
  | { state: 'unavailable'; reason: string };

export type BaseContentReader = (relativePath: string) => BaseContentResult;

export interface BaseContentsLookupOptions {
  projectRoot: string;
  base: string;
  relativePaths: readonly string[];
}

/** Read files as they were at a revision with one Git process. */
export function readBaseContents({
  projectRoot,
  base,
  relativePaths,
}: BaseContentsLookupOptions): Map<string, BaseContentResult> {
  const paths = [...new Set(relativePaths)];
  for (const path of paths) normalizeSafeProjectRelativePath(path);
  if (paths.length === 0) return new Map();
  try {
    const commit = resolveGitCommit(projectRoot, base);
    const output = execFileSync('git', ['cat-file', '--batch'], {
      cwd: projectRoot,
      input: paths.map((path) => `${commit}:./${path}\n`).join(''),
      maxBuffer: 256 * 1024 * 1024,
      timeout: 10_000,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const contents = parseCatFileBatchOutput(output, paths);
    return new Map(
      paths.map((path) => {
        const content = contents.get(path) ?? null;
        return [path, content === null ? { state: 'absent' } : { state: 'present', content }];
      }),
    );
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error))
      .replaceAll(/\s+/g, ' ')
      .trim()
      .slice(0, 500);
    return new Map(paths.map((path) => [path, { state: 'unavailable', reason: reason || 'Git gave no reason.' }]));
  }
}

/** A reader that remembers what it has read, starting with `preloadPaths`. */
export function createBaseContentReader({
  preloadPaths = [],
  ...revision
}: Omit<BaseContentsLookupOptions, 'relativePaths'> & { preloadPaths?: readonly string[] }): BaseContentReader {
  const known = readBaseContents({ ...revision, relativePaths: preloadPaths });
  return (relativePath) => {
    const found =
      known.get(relativePath) ?? readBaseContents({ ...revision, relativePaths: [relativePath] }).get(relativePath)!;
    known.set(relativePath, found);
    return found;
  };
}

function parseCatFileBatchOutput(output: Buffer, relativePaths: readonly string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  let offset = 0;
  for (const path of relativePaths) {
    const newline = output.indexOf(10, offset);
    if (newline < 0) throw new Error('git cat-file batch output ended before object header');
    const header = output.subarray(offset, newline).toString('utf-8');
    offset = newline + 1;
    if (header.endsWith(' missing')) {
      out.set(path, null);
      continue;
    }
    const { objectType, size } = catFileObjectHeader(header);
    if (offset + size > output.length) {
      throw new Error('git cat-file batch output ended before blob payload');
    }
    const payload = output.subarray(offset, offset + size);
    out.set(path, objectType === 'blob' ? payload.toString('utf-8') : null);
    offset += size;
    if (output[offset] === 10) offset += 1;
  }
  return out;
}

function catFileObjectHeader(header: string): { objectType: string; size: number } {
  const match = /^[0-9a-f]+ ([^ ]+) (\d+)$/.exec(header);
  if (!match) throw new Error(`unexpected git cat-file batch header: ${header}`);
  const [, objectType, rawSize] = match;
  const size = Number(rawSize);
  if (!Number.isFinite(size) || size < 0) throw new Error(`unexpected git cat-file batch size: ${header}`);
  return { objectType: objectType!, size };
}
