import { existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { LANGUAGE_SOURCE_EXTENSIONS } from '../../domain/project-input.js';
import type { SupportedLanguage } from '../../domain/types.js';
import { detectLanguages } from '../../reindex/detect.js';
import type { ScipDatabase } from '../../storage/db.js';
import { readSuppressionDir } from '../../storage/suppression-store.js';
import { evaluateSetupAgentResult, setupAgent } from '../agent-setup.js';
import { formatBytes, resolveCliProjectContext, resolveProjectRoot, withDb } from '../cli-context.js';
import {
  booleanOptionValue,
  commandOptions,
  dbCommand,
  numberOptionValue,
  printJsonEnvelope,
  stringArrayOptionValue,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { initProjectConfigDetailed, loadProjectConfig, SUPPORTED_LANGUAGES, validateProjectConfig } from '../config.js';
import { getIndexFreshness, type IndexFreshness } from '../index-freshness.js';
import { currentCliIndexGenerationObservationReceipt } from '../observation-receipt.js';
import { describeIndexer, getProjectReadiness, type ProjectReadiness } from '../project-readiness.js';
import { reindexConfiguredProject } from '../project-reindex.js';
import {
  chosenSetupOptions,
  describeReindex,
  renderProjectSetupReport,
  runProjectSetup,
  setupChoices,
  type ProjectSetupOptions,
} from '../project-setup.js';
import { promptSetupChecklist } from '../setup-wizard.js';
import { installSkills } from '../setup.js';
import {
  buildAutomatedSuppressionDecision,
  formatSuppressionWriteReceipt,
  writeSuppressionFile,
} from '../suppression-writer.js';
import { formatUninstallReport, runUninstall, selectUninstallScope } from '../uninstall.js';
import { evaluateArchitectureStop, renderArchitectureStopOutput } from './architecture-stop-hook.js';

// Commands that change something or describe the installation. Commands that
// answer questions about a project live under runtime/query-commands.
const SUPPORTED_LANGUAGE_SET = new Set<SupportedLanguage>(SUPPORTED_LANGUAGES);

export const handleArchitectureStopHook = dbCommand(({ db }) => {
  try {
    const evaluation = evaluateArchitectureStop(resolveProjectRoot(), db);
    process.stdout.write(`${JSON.stringify(renderArchitectureStopOutput(evaluation))}\n`);
  } catch (error) {
    const reason =
      'scip-query could not verify architecture at Stop: ' +
      `${error instanceof Error ? error.message : String(error)}. ` +
      'The Stop was blocked because the architecture result is unknown.';
    process.stdout.write(`${JSON.stringify({ decision: 'block', reason })}\n`);
  }
});

function supportedLanguages(values: readonly string[]): SupportedLanguage[] {
  const invalid = values.filter((value) => !SUPPORTED_LANGUAGE_SET.has(value as SupportedLanguage));
  if (invalid.length > 0)
    throw new Error(`Unknown language: ${invalid.join(', ')}. Supported languages: ${SUPPORTED_LANGUAGES.join(', ')}.`);
  return [...new Set(values)] as SupportedLanguage[];
}

export async function handleReindex(rawOpts: unknown): Promise<void> {
  const opts = commandOptions(rawOpts);
  const { projectRoot, config, paths } = resolveCliProjectContext();
  const json = booleanOptionValue(opts, 'json');
  const result = await reindexConfiguredProject(projectRoot, config, paths, {
    languages: supportedLanguages(stringArrayOptionValue(opts, 'language')),
    force: booleanOptionValue(opts, 'force'),
    allowPartial: booleanOptionValue(opts, 'allowPartial'),
    installMissing: booleanOptionValue(opts, 'installMissing'),
    trustProjectTools: booleanOptionValue(opts, 'trustProjectTools'),
    indexerConcurrency: numberOptionValue(opts, 'indexerConcurrency'),
    trigger: { kind: 'manual-cli', detail: 'scip-query reindex' },
    onStatus: json ? undefined : console.log,
  });
  if (json) return printJsonEnvelope('reindex', [], opts, result);
  console.log(describeReindex(result));
}

interface StatusReport {
  projectRoot: string;
  dbPath: string;
  freshness: IndexFreshness;
  stats?: { symbols: number; files: number; indexSizeBytes: number };
  /** Source files of an indexed language that its indexer said nothing about. */
  leftOut?: { language: SupportedLanguage; files: string[]; of: number }[];
}

export async function handleStatus(rawOpts: unknown): Promise<void> {
  const opts = commandOptions(rawOpts);
  const report = await projectStatus();
  if (booleanOptionValue(opts, 'json')) return printJsonEnvelope('status', [], opts, report);
  const { projectRoot, dbPath, freshness, stats, leftOut = [] } = report;
  console.log(`Project:  ${projectRoot}`);
  console.log(`Index:    ${dbPath}`);
  renderFreshness(freshness);
  for (const { language, files, of } of leftOut)
    console.log(
      `Left out: ${language}: ${files.length} of ${of} file(s), such as ${files[0]}. ` +
        'Its indexer follows the settings of the project itself.',
    );
  if (!stats) return;
  console.log(`Files:    ${stats.files}`);
  console.log(`Symbols:  ${stats.symbols}`);
  console.log(`Size:     ${formatBytes(stats.indexSizeBytes)}`);
}

async function projectStatus(): Promise<StatusReport> {
  const { projectRoot, config, paths } = resolveCliProjectContext();
  const freshness = await getIndexFreshness(projectRoot, config, paths);
  return {
    projectRoot,
    dbPath: paths.dbPath,
    freshness,
    ...(freshness.state !== 'missing' &&
      withDb((db) => ({
        stats: {
          ...db.get<{ symbols: number; files: number }>(
            'SELECT (SELECT count(*) FROM global_symbols) AS symbols, (SELECT count(*) FROM documents) AS files',
          )!,
          indexSizeBytes: statSync(paths.dbPath).size,
        },
        leftOut: leftOutFiles(db, freshness),
      }))),
  };
}

function leftOutFiles(db: ScipDatabase, { incomplete = [] }: IndexFreshness): StatusReport['leftOut'] {
  const failed = new Set(incomplete.map(({ language }) => language));
  const indexed = db.all<{ language: SupportedLanguage; files: number }>(
    'SELECT language, count(*) AS files FROM documents GROUP BY language',
  );
  const without = db
    .all<{ path: string }>('SELECT path FROM project_files WHERE path NOT IN (SELECT relative_path FROM documents)')
    .map(({ path }) => path);
  return indexed.flatMap(({ language, files: count }) => {
    const files = without.filter((path) => LANGUAGE_SOURCE_EXTENSIONS[language]?.includes(extname(path).toLowerCase()));
    return files.length > 0 && !failed.has(language) ? [{ language, files, of: count + files.length }] : [];
  });
}

function renderFreshness({ state, reason, remedy, lastRefresh, incomplete = [] }: IndexFreshness): void {
  console.log(`State:    ${state}. ${reason}${remedy ? ` ${remedy}` : ''}`);
  if (lastRefresh) {
    const { trigger, startedAt, durationMs, indexedFiles, removedFiles } = lastRefresh;
    const removed = removedFiles ? `, ${removedFiles} removed` : '';
    console.log(
      `Updated:  ${startedAt} by ${trigger.detail ?? trigger.kind} ` +
        `(${indexedFiles} file(s) indexed${removed}, ${(durationMs / 1000).toFixed(1)}s)`,
    );
  }
  for (const { language, reason: failure } of incomplete) console.log(`Missing:  ${language}: ${failure}`);
}

export async function handleDoctor(rawOpts: unknown): Promise<void> {
  const opts = commandOptions(rawOpts);
  const { projectRoot, config, paths } = resolveCliProjectContext();
  const configDiagnostics = validateProjectConfig(config, { projectRoot });
  const readiness = getProjectReadiness(projectRoot, config);
  const freshness = await getIndexFreshness(projectRoot, config, paths);
  const ok =
    configDiagnostics.every((diagnostic) => diagnostic.level !== 'error') &&
    readiness.languages.length > 0 &&
    readiness.indexers.every((indexer) => indexer.runnable);
  if (booleanOptionValue(opts, 'json'))
    printJsonEnvelope('doctor', [], opts, { projectRoot, ok, configDiagnostics, readiness, freshness });
  else {
    console.log(`Doctor: ${ok ? 'OK' : 'needs attention'}`);
    for (const { level, path, message } of configDiagnostics) console.log(`${level.toUpperCase()} ${path}: ${message}`);
    renderReadiness(readiness);
    renderFreshness(freshness);
  }
  process.exitCode = ok ? 0 : 1;
}

function renderReadiness({ languages, indexers, checkers, gitAvailable }: ProjectReadiness): void {
  console.log(`Languages: ${languages.join(', ') || 'none detected'}`);
  for (const indexer of indexers) console.log(`Indexer:  ${describeIndexer(indexer)}`);
  if (checkers.length > 0) console.log(`Checkers: ${checkers.join(', ')}, which cleanup-plan --verify runs`);
  if (!gitAvailable) console.log('Git:      not a Git checkout, so review, diff-impact and co-change have no history');
}

export function handleInstallSkills(rawOpts: unknown): void {
  const opts = commandOptions(rawOpts);
  const result = installSkills({ all: booleanOptionValue(opts, 'all') });
  const total = result.installed.length + result.alreadyLinked.length;
  console.log(
    `\n${result.installed.length} installed, ${result.alreadyLinked.length} already linked, ${result.pruned.length} pruned, ${result.skipped.length} skipped.`,
  );
  if (total > 0) {
    console.log('Skills will be available in your next Claude Code / Codex session.');
  }
}

export function handleInit(): void {
  const projectRoot = resolveProjectRoot();
  const languages = detectLanguages(projectRoot);
  const result = initProjectConfigDetailed(projectRoot, languages);
  console.log(
    result.changed
      ? `Config written to ${result.configPath}`
      : `Config already exists at ${result.configPath}; existing contents left unchanged.`,
  );
  console.log(`Detected languages: ${languages.join(', ') || '(none)'}`);
}

export function handleConfigValidate(rawOpts: unknown): void {
  const opts = commandOptions(rawOpts);
  const projectRoot = resolveProjectRoot();
  const config = loadProjectConfig(projectRoot);
  const suppressionRecords = readSuppressionDir(projectRoot);
  const diagnostics = [
    ...validateProjectConfig(config, { projectRoot }),
    ...suppressionRecords.compatibility.issues.map((issue) => ({
      level: 'error' as const,
      path: issue.path,
      message: issue.reason,
    })),
  ];
  if (booleanOptionValue(opts, 'json')) {
    printJsonEnvelope('config-validate', [], opts, { diagnostics });
  } else if (diagnostics.length === 0) {
    console.log('Config OK.');
  } else {
    for (const diagnostic of diagnostics) {
      console.log(`${diagnostic.level.toUpperCase()} ${diagnostic.path}: ${diagnostic.message}`);
    }
  }
  if (diagnostics.some((diagnostic) => diagnostic.level === 'error')) process.exitCode = 1;
}

export function handleSuppress(id: unknown, rawOpts: unknown): void {
  const opts = commandOptions(rawOpts);
  const reason = stringOptionValue(opts, 'reason');
  if (!reason || reason.trim() === '') {
    console.error('error: suppress requires --reason <text>.');
    process.exitCode = 1;
    return;
  }
  const reasonCode = stringOptionValue(opts, 'reasonCode');
  const evidence = stringArrayOptionValue(opts, 'evidence');
  if (!reasonCode || evidence.length === 0) {
    console.error(
      'error: suppress requires --reason-code <code> and at least one --evidence <source|config|test|graph>:<referent> so automatic adjudication has inspectable counterevidence.',
    );
    process.exitCode = 1;
    return;
  }
  try {
    const projectRoot = resolveProjectRoot();
    const observation = (() => {
      if (!evidence.some((entry) => entry.startsWith('graph:'))) return undefined;
      try {
        return withDb(() => currentCliIndexGenerationObservationReceipt());
      } catch {
        return undefined;
      }
    })();
    const suppression = {
      id: String(id),
      check: stringOptionValue(opts, 'check'),
      file: stringOptionValue(opts, 'file'),
      reason,
      expiresAt: stringOptionValue(opts, 'expiresAt'),
      decision: buildAutomatedSuppressionDecision(projectRoot, reasonCode, evidence, reason, observation),
    };
    const result = writeSuppressionFile(projectRoot, suppression, {
      expectedRevision: stringOptionValue(opts, 'replace'),
    });
    if (booleanOptionValue(opts, 'json')) {
      printJsonEnvelope('suppress', [String(id)], opts, result);
      return;
    }
    for (const line of formatSuppressionWriteReceipt(result, suppression)) console.log(line);
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}

export async function handleSetup(rawOpts: unknown): Promise<void> {
  const opts = commandOptions(rawOpts);
  const json = booleanOptionValue(opts, 'json');
  const asks = asksForSetupChoices({
    guided: booleanOptionValue(opts, 'guided'),
    yes: booleanOptionValue(opts, 'yes'),
    json,
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
  });
  const installMissing = booleanOptionValue(opts, 'installMissing');
  const options: ProjectSetupOptions = asks
    ? await askForSetupOptions()
    : {
        skills: opts['skills'] !== false,
        installIndexers: installMissing,
      };
  const report = await runProjectSetup({ ...options, ...(!json && { onStatus: console.log }) });
  if (json) printJsonEnvelope('setup', [], opts, report);
  else renderProjectSetupReport(report);
  process.exitCode = report.verdict === 'blocked' ? 1 : 0;
}

export function asksForSetupChoices(mode: {
  guided: boolean;
  yes: boolean;
  json: boolean;
  interactive: boolean;
}): boolean {
  const { guided, yes, json, interactive } = mode;
  if (guided && (yes || json))
    throw new Error(`--guided asks questions, so it cannot be combined with ${yes ? '--yes' : '--json'}.`);
  if (guided && !interactive) throw new Error('--guided needs a terminal. Use --yes to set up without questions.');
  return interactive && !yes && !json;
}

async function askForSetupOptions(): Promise<ProjectSetupOptions> {
  const { projectRoot, config } = resolveCliProjectContext();
  const readiness = getProjectReadiness(projectRoot, config);
  const hasGuidance = ['AGENTS.md', 'CLAUDE.md'].some((name) => existsSync(join(projectRoot, name)));
  return chosenSetupOptions(readiness, await promptSetupChecklist(setupChoices(readiness, hasGuidance)));
}

export async function handleSetupAgent(rawOpts: unknown): Promise<void> {
  commandOptions(rawOpts);
  const projectRoot = resolveProjectRoot();
  const result = await setupAgent(projectRoot);
  for (const target of result.written) console.log(`  done: ${target}`);
  for (const target of result.unchanged) console.log(`  ok:   ${target} (already wired)`);
  for (const skip of result.skipped) console.log(`  skip: ${skip.target} — ${skip.reason}`);
  const evaluation = evaluateSetupAgentResult(result);
  if (evaluation.verdict === 'ready') {
    console.log('\nProject agent guidance is configured for every selected target.');
  } else if (evaluation.verdict === 'partial') {
    console.log(
      `\nProject agent guidance is only partially configured: ${evaluation.ready} target(s) ready, ${evaluation.skipped} skipped. Resolve the skips before relying on every agent integration.`,
    );
  } else {
    console.log(
      `\nProject agent guidance was not configured: all ${evaluation.skipped} selected target(s) were skipped.`,
    );
  }
  if (evaluation.ready > 0) {
    console.log(
      'Configured agents can use compiler-backed exploration, impact, architecture, and health evidence. When declared architecture rules are ready, setup also installs the local architecture-only Stop hook.',
    );
  }
  process.exitCode = evaluation.verdict === 'ready' ? 0 : 1;
}

export function handleUninstall(rawOpts: unknown): void {
  const opts = commandOptions(rawOpts);
  const selection = selectUninstallScope({
    global: booleanOptionValue(opts, 'global'),
    project: booleanOptionValue(opts, 'project'),
    dryRun: booleanOptionValue(opts, 'dryRun'),
  });
  if (!selection.ok) {
    console.error(`error: ${selection.message}`);
    process.exitCode = 1;
    return;
  }
  const report = runUninstall({
    projectRoot: resolveProjectRoot(),
    global: selection.global,
    project: selection.project,
    dryRun: booleanOptionValue(opts, 'dryRun'),
  });

  if (booleanOptionValue(opts, 'json')) {
    printJsonEnvelope('uninstall', [], opts, report);
    return;
  }

  for (const line of formatUninstallReport(report, { verbose: booleanOptionValue(opts, 'verbose') })) console.log(line);
}
