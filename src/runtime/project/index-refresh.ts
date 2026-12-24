import { count } from '../../domain/wording.js';
import type { ProjectConfig } from '../../domain/types.js';
import { indexBacklog, indexSettings, readPublishedIndex } from '../../reindex/index-backlog.js';
import type { ReindexOptions } from '../../reindex/index.js';
import { indexInputMatcher } from '../../domain/project-input.js';
import { configuredIndexSelection, reindexConfiguredProject } from './project-reindex.js';

/** Indexers that took longer than this last time only run when asked for. */
const LANGUAGE_BUDGET_MS = 5_000;
/** How long a query waits for another process's update before answering from the index as it is. */
const LOCK_WAIT_MS = 15_000;

interface QueriedIndex {
  projectRoot: string;
  config: ProjectConfig;
  paths: { dbPath: string };
}

/**
 * Make sure a query sees the project as it is now. Building a missing index is
 * part of the query. When an existing one cannot be updated, the query still
 * answers from it and says so on stderr.
 */
export async function bringIndexUpToDate(
  { projectRoot, config, paths }: QueriedIndex,
  commandName: string,
  warn: (message: string) => void = console.error,
): Promise<void> {
  const published = readPublishedIndex(paths.dbPath);
  let found: ReindexOptions['found'];
  if (published) {
    const settings = indexSettings(configuredIndexSelection(config));
    const backlog = await indexBacklog(projectRoot, published, settings, { languageBudgetMs: LANGUAGE_BUDGET_MS });
    const postponed = backlog.postponed.flat();
    if (postponed.length) {
      const matches = indexInputMatcher(postponed);
      const changed = [...backlog.scan.edited, ...backlog.scan.removed].filter(matches).length;
      warn(
        `note: ${count(changed, `${postponed.join(', ')} file`)} changed since they were indexed, and their indexer is slow. ` +
          'To include the changes, run: scip-query doctor --rebuild',
      );
    }
    if (backlog.current) return;
    found = { published, backlog };
  } else warn('Building the index for this project. Later commands only update what changed.');
  try {
    const { skipped } = await reindexConfiguredProject(projectRoot, config, paths, {
      languageBudgetMs: LANGUAGE_BUDGET_MS,
      ...(published && { lockWaitMs: LOCK_WAIT_MS, found }),
      trigger: { kind: 'query', detail: `scip-query ${commandName}` },
    });
    if (!published && skipped.length)
      warn(`Not in the index: ${skipped.map(({ language }) => language).join(', ')} (scip-query doctor says why)`);
  } catch (error) {
    if (!published) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    warn(
      `warning: the index could not be updated (${reason}). ` +
        `This answer describes the project as of ${published.record.updatedAt}.`,
    );
  }
}
