import { execFileSync } from 'node:child_process';
import type { ScipDatabase } from '../storage/db.js';
import { isGenerated } from './generated.js';

export interface Commit {
  /** Unix time in seconds. */
  at: number;
  subject: string;
  /** Files the commit changed, relative to the project. */
  files: readonly string[];
}

/** A commit that touches more files than this says little about which of them belong together. */
export const SWEEPING = 20;
const FIX_SUBJECT = /\b(?:fix(?:es|ed)?|bug|regression|hotfix)\b/i;

const NOISE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|[^/]+[.-]lock(?:\.(?:ya?ml|json))?|bun\.lockb|\.SRCINFO|CHANGELOG(?:\.[a-z]+)?|[^/]+\.(?:map|tsbuildinfo))$|(?:^|\/)(?:dist|build|out|node_modules)\//i;

/** Lock files, changelogs and generated files change with everything. */
export const changesWithEverything = (db: ScipDatabase, file: string): boolean =>
  NOISE.test(file) || isGenerated(db, file);

/** The latest commits, newest first, merges left out. Null when there is no git history. */
export function latestCommits(projectRoot: string, count: number, file?: string): Commit[] | null {
  const args = ['-c', 'core.quotePath=false', 'log', '--no-merges', '--name-only', '--relative', '-n', String(count)];
  // Following renames costs git 17 times as long, and a file's old name is gone anyway.
  args.push('--no-renames', '--pretty=format:%x01%ct%x00%s');
  if (file !== undefined) args.push('--full-diff', '--', file);
  let log: string;
  try {
    log = execFileSync('git', args, {
      cwd: projectRoot,
      encoding: 'utf-8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });
  } catch {
    return null;
  }
  return log
    .split('\x01')
    .slice(1)
    .map((block) => {
      const [heading = '', ...files] = block.split('\n').filter((line) => line !== '');
      const [at, subject = ''] = heading.split('\0');
      return { at: Number(at), subject, files };
    });
}

export interface ChangedTogether {
  /** In alphabetical order. */
  files: readonly [string, string];
  /** How many commits changed both. */
  together: number;
  /** How many commits changed each of them. */
  changes: readonly [number, number];
  /** Every shared commit counts 1 / (its other files), so that focused commits weigh more than sweeping ones. */
  weight: number;
  last: Commit;
}

/** Counts, for every two files the test lets through, the commits that changed both. */
export function changedTogether(
  commits: readonly Commit[],
  isWanted: (file: string) => boolean,
  mustInclude?: string,
): ChangedTogether[] {
  const changes = new Map<string, number>();
  const pairs = new Map<string, { together: number; weight: number; last: Commit }>();
  for (const commit of commits) {
    if (commit.files.length > SWEEPING) continue;
    const files = commit.files.filter(isWanted).sort();
    for (const file of files) changes.set(file, (changes.get(file) ?? 0) + 1);
    for (const [index, first] of files.entries())
      for (const second of files.slice(index + 1)) {
        if (mustInclude !== undefined && first !== mustInclude && second !== mustInclude) continue;
        const key = `${first}\0${second}`;
        const pair = pairs.get(key) ?? { together: 0, weight: 0, last: commit };
        pair.together += 1;
        pair.weight += 1 / (commit.files.length - 1);
        pairs.set(key, pair);
      }
  }
  return [...pairs].map(([key, pair]) => {
    const [first, second] = key.split('\0') as [string, string];
    return { files: [first, second] as const, changes: [changes.get(first)!, changes.get(second)!] as const, ...pair };
  });
}

/** What the latest commits to one file say about changing it. */
export interface FileHistory {
  /** Commits looked at, at most 50. */
  changes: number;
  fixChanges: number;
  /** Unix time in seconds. */
  lastChangedAt: number;
  /** Files changed in the same commits at least twice, most often first. */
  partners: { file: string; together: number }[];
}

/** Null when git has no record of the file. */
export function fileHistory(
  projectRoot: string,
  file: string,
  isWanted: (file: string) => boolean,
): FileHistory | null {
  const commits = latestCommits(projectRoot, 50, file);
  if (!commits || commits.length === 0) return null;
  return {
    changes: commits.length,
    fixChanges: commits.filter(({ subject }) => FIX_SUBJECT.test(subject)).length,
    lastChangedAt: commits[0]!.at,
    partners: changedTogether(commits, (other) => other === file || isWanted(other), file)
      .filter(({ together }) => together > 1)
      .sort((left, right) => right.together - left.together || right.weight - left.weight)
      .slice(0, 5)
      .map(({ files, together }) => ({ file: files[0] === file ? files[1] : files[0], together })),
  };
}
