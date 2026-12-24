import { existsSync, renameSync, rmSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import type { IndexerConfig, SupportedLanguage } from '../domain/types.js';
import { monotonicNowMs } from '../domain/time.js';
import { abortSignalReason, throwIfSignalAborted } from '../platform/abort-signal.js';
import { toPortableCommand } from '../platform/binary.js';
import { BoundedProcessError, PROCESS_TIMEOUT_MS, runBoundedProcess } from '../platform/bounded-process.js';
import { revalidateTrustedProjectTool, type TrustedProjectToolIdentity } from '../platform/indexer-toolchain.js';
import { runWithConcurrency } from '../platform/structured-concurrency.js';

const INDEXER_FAILURE_DETAIL_LIMIT = 8 * 1024;

export interface PreparedIndexerRun {
  language: SupportedLanguage;
  label: string;
  scipPath: string;
  config: IndexerConfig;
  resolvedBinary: string;
  binary: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  trustedProjectTool?: TrustedProjectToolIdentity;
}

interface IndexerRunResult {
  language: SupportedLanguage;
  /** Time spent running the indexer, including a failed attempt. */
  durationMs: number;
  /** Why there is no output. */
  failure?: string;
}

interface IndexerAttempt {
  result: IndexerRunResult;
  retryable: boolean;
}

interface DefaultOutputBackup {
  defaultOutputPath: string;
  backupPath: string | null;
}

function moveDefaultOutputIfNeeded(config: IndexerConfig, projectRoot: string, outputScip: string): void {
  if (!config.defaultOutputPath) {
    return;
  }

  const defaultOutputPath = join(projectRoot, config.defaultOutputPath);
  if (outputScip !== defaultOutputPath && existsSync(defaultOutputPath)) {
    renameSync(defaultOutputPath, outputScip);
  }
}

function takeDefaultOutputBackup(
  config: IndexerConfig,
  projectRoot: string,
  outputScip: string,
): DefaultOutputBackup | null {
  if (!config.defaultOutputPath) {
    return null;
  }

  const defaultOutputPath = join(projectRoot, config.defaultOutputPath);
  if (defaultOutputPath === outputScip) {
    return null;
  }

  const backupPath = `${outputScip}.default-output-backup`;
  rmSync(backupPath, { force: true });
  if (existsSync(defaultOutputPath)) {
    renameSync(defaultOutputPath, backupPath);
    return { defaultOutputPath, backupPath };
  }
  return { defaultOutputPath, backupPath: null };
}

function restoreDefaultOutputBackup(backup: DefaultOutputBackup | null): void {
  if (!backup) {
    return;
  }

  rmSync(backup.defaultOutputPath, { force: true });
  if (backup.backupPath && existsSync(backup.backupPath)) {
    renameSync(backup.backupPath, backup.defaultOutputPath);
  }
}

export function resolveIndexerConcurrency(runCount: number, configured?: number): number {
  if (runCount <= 1) {
    return 1;
  }

  const envValue = Number(process.env['SCIP_QUERY_INDEXER_CONCURRENCY'] ?? 0);
  const requested =
    Number.isFinite(configured) && configured && configured > 0
      ? configured
      : Number.isFinite(envValue) && envValue > 0
        ? envValue
        : Math.min(8, Math.max(1, cpus().length));
  return Math.max(1, Math.min(runCount, Math.floor(requested)));
}

export async function runPreparedIndexers(
  runs: readonly PreparedIndexerRun[],
  projectRoot: string,
  onStatus: (message: string) => void,
  configuredConcurrency?: number,
  signal?: AbortSignal,
): Promise<IndexerRunResult[]> {
  throwIfSignalAborted(signal, 'Reindex cancelled by its owner.');
  // Indexers that always write to the same file in the project have to take turns.
  const defaultOutputRuns = runs.filter((run) => run.config.defaultOutputPath);
  const directOutputRuns = runs.filter((run) => !run.config.defaultOutputPath);
  const results: IndexerRunResult[] = [];

  results.push(
    ...(await runIndexerPool(
      directOutputRuns,
      resolveIndexerConcurrency(directOutputRuns.length, configuredConcurrency),
      projectRoot,
      onStatus,
      signal,
    )),
  );

  for (const run of defaultOutputRuns) {
    throwIfSignalAborted(signal, 'Reindex cancelled by its owner.');
    results.push((await runPreparedIndexer(run, projectRoot, onStatus, signal)).result);
  }

  return results;
}

async function runIndexerPool(
  pool: readonly PreparedIndexerRun[],
  concurrency: number,
  projectRoot: string,
  onStatus: (message: string) => void,
  signal?: AbortSignal,
): Promise<IndexerRunResult[]> {
  const attempts = await runWithConcurrency(pool, Math.max(1, concurrency), (run) =>
    runPreparedIndexer(run, projectRoot, onStatus, signal),
  );
  if (concurrency <= 1) return attempts.map(({ result }) => result);

  const retryResults = new Map<SupportedLanguage, IndexerRunResult>();
  for (const failed of attempts.filter((attempt) => attempt.retryable)) {
    const run = pool.find((candidate) => candidate.language === failed.result.language);
    if (!run) continue;
    onStatus(`Retrying ${run.label} indexer serially after parallel failure...`);
    throwIfSignalAborted(signal, 'Reindex cancelled by its owner.');
    retryResults.set(run.language, (await runPreparedIndexer(run, projectRoot, onStatus, signal)).result);
  }
  return attempts.map(({ result }) => retryResults.get(result.language) ?? result);
}

// scip-query: ignore-extract — this is the per-indexer backup/run/restore
// safety sequence; the default-output recovery has to remain in one visible
// try/finally block.
async function runPreparedIndexer(
  run: PreparedIndexerRun,
  projectRoot: string,
  onStatus: (message: string) => void,
  signal?: AbortSignal,
): Promise<IndexerAttempt> {
  throwIfSignalAborted(signal, 'Reindex cancelled by its owner.');
  onStatus(`Indexing ${run.label} with ${run.resolvedBinary}...`);
  rmSync(run.scipPath, { force: true });
  const defaultOutputBackup = takeDefaultOutputBackup(run.config, projectRoot, run.scipPath);
  const startedAt = monotonicNowMs();

  try {
    if (run.trustedProjectTool) {
      revalidateTrustedProjectTool(projectRoot, run.trustedProjectTool);
    }
    const spawnable = toPortableCommand(run.binary, run.args);
    const completed = await runBoundedProcess({
      command: spawnable.binary,
      args: spawnable.args,
      label: `${run.label} indexer`,
      cwd: projectRoot,
      env: run.env,
      timeoutMs: resolveIndexerTimeoutMs(),
      maxStdoutBytes: 50 * 1024 * 1024,
      maxStderrBytes: 50 * 1024 * 1024,
      signal,
    });
    if (completed.status !== 0) {
      const detail = errorLine(completed.stderr);
      throw new Error(`${run.resolvedBinary} exited with status ${completed.status}${detail ? `: ${detail}` : ''}`);
    }
    moveDefaultOutputIfNeeded(run.config, projectRoot, run.scipPath);
  } catch (err) {
    if (signal?.aborted) throw abortSignalReason(signal, 'Reindex cancelled by its owner.');
    return failedAttempt(run, failureDetail(err), startedAt, isTransientIndexerFailure(err));
  } finally {
    restoreDefaultOutputBackup(defaultOutputBackup);
  }

  if (!existsSync(run.scipPath))
    return failedAttempt(run, `completed but did not produce ${run.scipPath}`, startedAt, false);
  return { result: { language: run.language, durationMs: monotonicNowMs() - startedAt }, retryable: false };
}

function failedAttempt(run: PreparedIndexerRun, detail: string, startedAt: number, retryable: boolean): IndexerAttempt {
  const failure = `${run.resolvedBinary} indexer ${detail}`;
  return { result: { language: run.language, durationMs: monotonicNowMs() - startedAt, failure }, retryable };
}

function failureDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length <= INDEXER_FAILURE_DETAIL_LIMIT
    ? `failed: ${message}`
    : `failed: ${message.slice(0, INDEXER_FAILURE_DETAIL_LIMIT)}\n[indexer failure detail truncated]`;
}

function resolveIndexerTimeoutMs(): number {
  const configured = Number(process.env['SCIP_QUERY_INDEXER_TIMEOUT_MS']);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : PROCESS_TIMEOUT_MS.indexer;
}

function isTransientIndexerFailure(error: unknown): boolean {
  if (error instanceof BoundedProcessError) {
    return error.kind === 'spawn' && isTransientErrorCode(error.cause);
  }
  return isTransientErrorCode(error);
}

function isTransientErrorCode(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EAGAIN' || code === 'ENOMEM' || code === 'EMFILE' || code === 'ENFILE' || code === 'ETXTBSY';
}

// scip-query: ignore-twin — indexer scheduling and Rust request scheduling have different failure policy.

const LONGEST_DETAIL = 300;

/** The line of an indexer's output most likely to say what went wrong. Progress and stack traces surround it. */
function errorLine(output: string): string {
  const lines = output.split('\n').flatMap((line) => line.trim() || []);
  const found = lines.filter((line) => /^(?:\w*Error|error|fatal|panic)\b/i.test(line)).at(-1) ?? lines.at(-1) ?? '';
  return found.slice(0, LONGEST_DETAIL);
}
