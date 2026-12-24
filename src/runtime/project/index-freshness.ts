import { count } from '../../domain/wording.js';
import type { LastRefreshMetadata, ProjectConfig, SupportedLanguage } from '../../domain/types.js';
import { indexBacklog, indexSettings, readPublishedIndex, type IndexBacklog } from '../../reindex/index-backlog.js';
import { configuredIndexSelection } from './project-reindex.js';

type IndexFreshnessState = 'fresh' | 'stale' | 'missing';

/** How an index compares with the project as it is now. */
export interface IndexFreshness {
  state: IndexFreshnessState;
  checkedAt: string;
  reason: string;
  remedy?: string;
  updatedAt?: string;
  lastRefresh?: LastRefreshMetadata;
  /** Languages without rows, or with rows older than their sources, and why. */
  incomplete?: { language: SupportedLanguage; reason: string }[];
}

export async function getIndexFreshness(
  projectRoot: string,
  config: ProjectConfig,
  { dbPath }: { dbPath: string },
): Promise<IndexFreshness> {
  const checkedAt = new Date().toISOString();
  const published = readPublishedIndex(dbPath);
  if (!published)
    return {
      state: 'missing',
      checkedAt,
      reason: 'There is no index yet, or another version of scip-query wrote it.',
      remedy: 'The next query builds it. To build it now, run: scip-query reindex',
    };
  const { record } = published;
  const backlog = await indexBacklog(projectRoot, published, indexSettings(configuredIndexSelection(config)));
  const outdated = describeBacklog(backlog);
  const incomplete = record.languages.flatMap(({ language, failure }) =>
    failure ? [{ language, reason: failure }] : [],
  );
  return {
    state: outdated ? 'stale' : 'fresh',
    checkedAt,
    reason: outdated ?? 'The index matches the current files.',
    ...(outdated && { remedy: 'The next query updates it. To update it now, run: scip-query reindex' }),
    updatedAt: record.updatedAt,
    lastRefresh: record.lastRefresh,
    ...(incomplete.length && { incomplete }),
  };
}

function describeBacklog({ engine, external, dropped, scan }: IndexBacklog): string | undefined {
  if (engine === 'nothing' && !external.length && !dropped.length) return undefined;
  const changed = scan.edited.length + scan.removed.length;
  return changed
    ? `${count(changed, 'file')} changed since the index was updated.`
    : 'The configuration or the installed packages changed since the index was updated.';
}
