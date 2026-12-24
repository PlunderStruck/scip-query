import { join } from 'node:path';
import {
  describeIndexerBinary,
  getIndexerExecutionEnv,
  isIndexerInstalled,
  resolveIndexerBinary,
  resolveProjectLocalIndexerBinary,
  type TrustedProjectToolIdentity,
  trustProjectLocalIndexerBinary,
} from '../platform/indexer-toolchain.js';
import { inheritedMaxOldSpaceMb, nodeOptionsWithMaxOldSpace } from '../platform/node-options.js';
import { type PreparedIndexerRun, runPreparedIndexers } from './indexer-runner.js';
import type { IndexerConfig } from '../domain/types.js';
import { type ExternalLanguage, getIndexerConfig } from './indexers.js';
import { tryInstallIndexer } from './install.js';

const DEFAULT_HEAP_MB = 8192;

interface ExternalIndexerOptions {
  root: string;
  /** Folder the indexers write their files to. */
  scratch: string;
  clojureConfigPath: string | null;
  /** Install missing indexers instead of reporting them. */
  installMissing: boolean;
  /** Run indexers that live in the project's own files. */
  trustProjectTools: boolean;
  concurrency?: number;
  signal?: AbortSignal;
  onStatus: (message: string) => void;
}

/** What one indexer produced for the languages it covers. */
export interface ExternalIndexerOutcome {
  languages: ExternalLanguage[];
  durationMs: number;
  /** The SCIP file it wrote, or why there is none. */
  output: { file: string } | { failure: string };
}

/** Run the indexer of each group, several at once. */
export async function runExternalIndexers(
  groups: readonly ExternalLanguage[][],
  options: ExternalIndexerOptions,
): Promise<ExternalIndexerOutcome[]> {
  const prepared = groups.map((languages) => prepareRun(languages, options));
  const runs = prepared.flatMap((outcome) => ('run' in outcome ? [outcome.run] : []));
  const results = await runPreparedIndexers(runs, options.root, options.onStatus, options.concurrency, options.signal);
  const byLanguage = new Map(results.map((result) => [result.language, result]));
  return prepared.map((outcome) => {
    if ('failure' in outcome)
      return { languages: outcome.languages, durationMs: 0, output: { failure: outcome.failure } };
    const { language, scipPath } = outcome.run;
    const { durationMs, failure } = byLanguage.get(language)!;
    return {
      languages: outcome.languages,
      durationMs,
      output: failure ? { failure } : { file: scipPath },
    };
  });
}

function prepareRun(
  languages: ExternalLanguage[],
  options: ExternalIndexerOptions,
): { languages: ExternalLanguage[] } & ({ run: PreparedIndexerRun } | { failure: string }) {
  const language = languages[0]!;
  const config = getIndexerConfig(language);
  const tool = locateIndexer(language, options);
  if ('failure' in tool) return { languages, failure: tool.failure };
  const { binary: resolvedBinary, trusted } = tool;
  const scipPath = join(options.scratch, `${language}.scip`);
  const { binary, args } = config.indexArgs({
    projectRoot: options.root,
    outputPath: scipPath,
    indexerBinary: resolvedBinary,
    configPath: language === 'clojure' ? (options.clojureConfigPath ?? undefined) : undefined,
  });
  const heapMb = inheritedMaxOldSpaceMb(process.env['NODE_OPTIONS']) ?? DEFAULT_HEAP_MB;
  const environment = { ...process.env, NODE_OPTIONS: nodeOptionsWithMaxOldSpace(process.env['NODE_OPTIONS'], heapMb) };
  return {
    languages,
    run: {
      language,
      label: languages.join(', '),
      scipPath,
      config,
      resolvedBinary,
      binary,
      args,
      env: getIndexerExecutionEnv(config, environment, resolvedBinary),
      ...(trusted && { trustedProjectTool: trusted }),
    },
  };
}

function locateIndexer(
  language: ExternalLanguage,
  { root, trustProjectTools, installMissing, onStatus }: ExternalIndexerOptions,
): { binary: string; trusted?: TrustedProjectToolIdentity } | { failure: string } {
  const config = getIndexerConfig(language);
  const name = describeIndexerBinary(config);
  const inProject = resolveProjectLocalIndexerBinary(config, root);
  if (trustProjectTools && inProject) {
    const trusted = trustProjectLocalIndexerBinary(config, root);
    if (trusted?.executable) {
      onStatus(
        `Trusted project-local ${language} indexer ${trusted.relativePath} ` +
          `(${trusted.sha256.slice(0, 12)}…, ${trusted.canonicalPath}).`,
      );
      return { binary: trusted.canonicalPath, trusted };
    }
    if (trusted) return { failure: `${trusted.relativePath} is not executable; refusing project-local indexer.` };
  }
  const installed = resolveIndexerBinary(config);
  if (installed) return { binary: installed };
  if (inProject)
    return {
      failure:
        `${name} is available only as repository-local code at ${inProject}. ` +
        'Review that exact tool and rerun with --trust-project-tools.',
    };
  if (!installMissing) return { failure: `${name} is not on PATH. ${howToInstall(config)}` };
  onStatus(`${name} not found. Attempting auto-install...`);
  if (isIndexerInstalled(config) || tryInstallIndexer(config, onStatus)) {
    const added = resolveIndexerBinary(config);
    if (added) return { binary: added };
  }
  return {
    failure: `${name} could not be auto-installed. ${config.installUrl ? `Install manually from ${config.installUrl}` : `Install ${name} and put it on PATH.`}`,
  };
}

const howToInstall = ({ installMethods, installUrl }: IndexerConfig): string =>
  installMethods?.length
    ? 'Install it with: scip-query reindex --install-missing'
    : `Install it from ${installUrl ?? 'its project'}`;
