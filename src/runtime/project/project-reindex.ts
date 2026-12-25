import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectConfig, RefreshTrigger } from '../../domain/types.js';
import { removeAbandonedCaches } from '../../platform/abandoned-caches.js';
import { resolveCacheDirPath } from '../../platform/cache-layout.js';
import { listGitWorktrees } from '../../platform/git-worktree.js';
import type { ReindexOptions, ReindexResult } from '../../reindex/index.js';
import type { IndexSelection } from '../../reindex/index-backlog.js';

/** What the project's configuration says to index. */
export function configuredIndexSelection(config: ProjectConfig): IndexSelection {
  return {
    languages: config.languages,
    clojureConfigPath: config.indexer?.clojure?.configPath,
  };
}

/** Bring the configured index up to date. */
export async function reindexConfiguredProject(
  projectRoot: string,
  config: ProjectConfig,
  { dbPath }: { dbPath: string },
  {
    languages,
    indexerConcurrency,
    ...options
  }: Omit<ReindexOptions, 'projectRoot' | 'outputDb' | 'trigger'> & {
    trigger: RefreshTrigger;
  },
): Promise<ReindexResult> {
  // Only loaded when there is something to index.
  const { reindex } = await import('../../reindex/index.js');
  const configured = configuredIndexSelection(config);
  const isFirst = !existsSync(dbPath);
  const result = await reindex({
    ...configured,
    ...options,
    projectRoot,
    outputDb: dbPath,
    languages: languages?.length ? languages : configured.languages,
    indexerConcurrency: indexerConcurrency ?? config.indexerConcurrency,
    seeds: () => siblingIndexes(projectRoot, config),
  });
  // Whoever makes a worktree has most likely deleted others.
  if (isFirst) removeAbandonedCaches();
  return result;
}

/** Where the other worktrees of this repository keep their indexes. */
function siblingIndexes(projectRoot: string, config: ProjectConfig): string[] {
  const own = resolveCacheDirPath(projectRoot, config);
  return listGitWorktrees(projectRoot)
    .filter(({ bare, prunable }) => !bare && !prunable)
    .map(({ path }) => resolveCacheDirPath(path, config))
    .filter((folder) => folder !== own)
    .map((folder) => join(folder, 'index.db'));
}
