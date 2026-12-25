import { count } from '../../domain/wording.js';
import { formatBytes, resolveCliProjectContext, type CliProjectContext } from '../project/cli-context.js';
import { configProblems, type ConfigDiagnostic } from '../project/config.js';
import { getIndexFreshness, type IndexFreshness } from '../project/index-freshness.js';
import { indexContents, type IndexContents } from '../project/index-contents.js';
import { reindexConfiguredProject } from '../project/project-reindex.js';
import { describeIndexer, getProjectReadiness, type ProjectReadiness } from './project-readiness.js';

interface DoctorReport {
  projectRoot: string;
  ok: boolean;
  /** What is wrong with .scipquery.json or a recorded suppression. */
  problems: ConfigDiagnostic[];
  readiness: ProjectReadiness;
  freshness: IndexFreshness;
  /** Null as long as nothing was indexed. */
  index: IndexContents | null;
}

interface RebuildOptions {
  /** Run indexers installed inside this project. */
  trustProjectTools: boolean;
  onStatus?: (message: string) => void;
}

/** What scip-query knows about this project, and what is in its way. */
export async function examineProject(rebuild?: RebuildOptions): Promise<DoctorReport> {
  const context = resolveCliProjectContext();
  const { projectRoot, config, paths } = context;
  const problems = configProblems(projectRoot, config);
  if (rebuild) await rebuildIndex(context, rebuild);
  const readiness = getProjectReadiness(projectRoot, config);
  const freshness = await getIndexFreshness(projectRoot, config, paths);
  return {
    projectRoot,
    ok:
      problems.every(({ level }) => level !== 'error') &&
      readiness.languages.length > 0 &&
      readiness.indexers.every(({ runnable }) => runnable),
    problems,
    readiness,
    freshness,
    index: freshness.state === 'missing' ? null : indexContents(paths.dbPath, freshness),
  };
}

function rebuildIndex({ projectRoot, config, paths }: CliProjectContext, options: RebuildOptions): Promise<unknown> {
  return reindexConfiguredProject(projectRoot, config, paths, {
    ...options,
    force: true,
    allowPartial: true,
    trigger: { kind: 'manual-cli', detail: 'scip-query doctor --rebuild' },
  });
}

export function describeExamination(report: DoctorReport): string[] {
  const { projectRoot, ok, problems, readiness, freshness, index } = report;
  const { languages, indexers, checkers, gitAvailable } = readiness;
  // What has no indexer is said with the indexers.
  const runnable = new Set(indexers.filter((one) => one.runnable).map(({ language }) => language));
  const missing = (freshness.incomplete ?? []).filter(({ language }) => runnable.has(language));
  return [
    ok ? 'Everything works.' : 'Something needs attention.',
    ...problems.map(({ level, path, message }) => `${level.toUpperCase()} ${path}: ${message}`),
    `Project:   ${projectRoot}`,
    `Languages: ${languages.join(', ') || 'none detected'}`,
    ...indexers.map((indexer) => `Indexer:   ${describeIndexer(indexer)}`),
    ...(checkers.length > 0 ? [`Checkers:  ${checkers.join(', ')}, which dead --patch runs`] : []),
    ...(gitAvailable ? [] : ['Git:       not a Git checkout, so review has nothing to compare with']),
    ...describeIndex(freshness, index),
    ...missing.map(({ language, reason }) => `Missing:   ${language}: ${reason}`),
  ];
}

function describeIndex({ reason, remedy, lastRefresh }: IndexFreshness, index: IndexContents | null): string[] {
  const lines = [`Index:     ${reason}${remedy ? ` ${remedy}` : ''}`];
  if (index) {
    const { files, symbols, bytes, path, leftOut, components } = index;
    lines.push(`Holds:     ${count(files, 'file')}, ${count(symbols, 'symbol')} (${formatBytes(bytes)}, ${path})`);
    if (components > 0)
      lines.push(
        `Not read:  ${count(components, 'component')} (.vue, .svelte, .astro). Answers find what they use in their text.`,
      );
    for (const { language, files, of } of leftOut)
      lines.push(
        `Left out:  ${language}: ${files.length} of ${count(of, 'file')}, such as ${files[0]}. ` +
          'Its indexer follows the settings of the project itself.',
      );
  }
  if (lastRefresh) {
    const { trigger, startedAt, durationMs, indexedFiles, removedFiles } = lastRefresh;
    const removed = removedFiles ? `, ${removedFiles} removed` : '';
    lines.push(
      `Updated:   ${startedAt} by ${trigger.detail ?? trigger.kind} ` +
        `(${count(indexedFiles, 'file')} indexed${removed}, ${(durationMs / 1000).toFixed(1)}s)`,
    );
  }
  return lines;
}
