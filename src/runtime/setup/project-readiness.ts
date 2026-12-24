import { execFileSync } from 'node:child_process';
import type { ProjectConfig, SupportedLanguage } from '../../domain/types.js';
import { getIndexerDependencyStatus, type IndexerDependencyStatus } from '../../platform/indexer-toolchain.js';
import { detectLanguages } from '../../reindex/detect.js';
import { isEngineLanguage } from '../../reindex/engine.js';
import { getIndexerConfig } from '../../reindex/indexers.js';
import { detectCheckers } from '../cleanup/project-checkers.js';

/** What scip-query can do with a project as it is installed now. */
export interface ProjectReadiness {
  languages: SupportedLanguage[];
  /** Programs that index the languages scip-query does not index itself. */
  indexers: IndexerDependencyStatus[];
  /** What `cleanup-plan --verify` would run for languages other than TypeScript and JavaScript. */
  checkers: string[];
  gitAvailable: boolean;
}

export function getProjectReadiness(projectRoot: string, config: ProjectConfig): ProjectReadiness {
  const languages = config.languages ?? detectLanguages(projectRoot);
  return {
    languages,
    indexers: languages.flatMap((language) =>
      isEngineLanguage(language) ? [] : [getIndexerDependencyStatus(getIndexerConfig(language), projectRoot)],
    ),
    checkers: detectCheckers(projectRoot).map((checker) => checker.label),
    gitAvailable: isGitCheckout(projectRoot),
  };
}

/** One line per indexer, for people. */
export function describeIndexer({
  language,
  binaryLabel,
  installed,
  runnable,
  resolvedBinary,
  note,
  installUrl,
}: IndexerDependencyStatus): string {
  const state = runnable ? 'OK' : installed ? 'BROKEN' : 'MISSING';
  const installs = !isEngineLanguage(language) && getIndexerConfig(language).installMethods?.length;
  const source = installs ? 'scip-query reindex --install-missing' : installUrl;
  const details = [resolvedBinary, note, !runnable && source && `install: ${source}`].filter(Boolean);
  return `${state} ${language}: ${binaryLabel}${details.length ? ` (${details.join('; ')})` : ''}`;
}

function isGitCheckout(projectRoot: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: projectRoot,
      stdio: 'ignore',
      timeout: 10_000,
    });
    return true;
  } catch {
    return false;
  }
}
