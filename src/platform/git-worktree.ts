import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

interface GitWorktreeRecord {
  path: string;
  bare: boolean;
  prunable: boolean;
}

/** Which checkout a result was read from, and the commit it stood on. */
export interface GitWorktreeContext {
  worktreeId: string;
  headCommit?: string;
  treeOid?: string;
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

/** Undefined outside a Git checkout. A repository without commits has no commit or tree. */
export function resolveGitWorktreeContext(projectRoot: string): GitWorktreeContext | undefined {
  const folders = ['rev-parse', '--show-toplevel', '--absolute-git-dir'];
  const output = runGit(projectRoot, [...folders, 'HEAD', 'HEAD^{tree}']) ?? runGit(projectRoot, folders);
  if (!output) return undefined;
  const [root, gitDir, headCommit, treeOid] = output.split('\n');
  if (!root || !gitDir) return undefined;
  return {
    worktreeId: createHash('sha256')
      .update(`worktree\0${canonicalPath(root)}\0${canonicalPath(gitDir)}`)
      .digest('hex')
      .slice(0, 24),
    ...(headCommit && { headCommit }),
    ...(treeOid && { treeOid }),
  };
}

export function listGitWorktrees(projectRoot: string): GitWorktreeRecord[] {
  const output = runGit(projectRoot, ['worktree', 'list', '--porcelain', '-z']);
  return output === undefined ? [] : parseGitWorktreeList(output);
}

/** Records are separated by an empty field; each starts with its path. */
export function parseGitWorktreeList(output: string): GitWorktreeRecord[] {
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
