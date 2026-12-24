import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

interface GitWorktreeRecord {
  path: string;
  bare: boolean;
  prunable: boolean;
}

const GIT_OBJECT_ID = /^[0-9a-f]{40,64}$/;

export function resolveGitCommit(projectRoot: string, revision: string): string {
  if (!revision || revision.startsWith('-') || /[\0\r\n]/.test(revision)) {
    throw new Error(`Invalid Git revision ${JSON.stringify(revision)}.`);
  }
  const commit = runGit(projectRoot, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]);
  if (!commit || !GIT_OBJECT_ID.test(commit)) {
    throw new Error(`Git revision ${JSON.stringify(revision)} does not resolve to exactly one commit.`);
  }
  return commit;
}

export function listGitWorktrees(projectRoot: string): GitWorktreeRecord[] {
  const output = runGit(projectRoot, ['worktree', 'list', '--porcelain', '-z']);
  return output === undefined ? [] : parseGitWorktreeList(output);
}

/** Records are separated by an empty field; each starts with its path. */
function parseGitWorktreeList(output: string): GitWorktreeRecord[] {
  return output
    .split('\0\0')
    .map((record) => record.split('\0'))
    .flatMap((fields) => {
      const path = fields.find((field) => field.startsWith('worktree '))?.slice('worktree '.length);
      if (!path) return [];
      const has = (attribute: string): boolean =>
        fields.some((field) => field === attribute || field.startsWith(`${attribute} `));
      return [{ path: canonicalPath(path), bare: has('bare'), prunable: has('prunable') }];
    });
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function runGit(projectRoot: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd: projectRoot,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      killSignal: 'SIGKILL',
    }).trimEnd();
  } catch {
    return undefined;
  }
}
