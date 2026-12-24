import { count } from '../../domain/wording.js';
import { existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { LANGUAGE_SOURCE_EXTENSIONS } from '../../domain/project-input.js';
import type { SupportedLanguage } from '../../domain/types.js';
import { findingWithId } from '../../queries/health/find-finding.js';
import { detectLanguages } from '../../reindex/detect.js';
import type { ScipDatabase } from '../../storage/db.js';
import { readSuppressionDir } from '../../storage/suppression-store.js';
import { evaluateSetupAgentResult, setupAgent } from '../setup/agent-setup.js';
import { formatBytes, resolveCliProjectContext, resolveProjectRoot, withDb } from '../project/cli-context.js';
import {
  booleanOptionValue,
  commandOptions,
  dbCommand,
  numberOptionValue,
  stringArrayOptionValue,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { printJson } from '../command-kit/json-output.js';
import {
  initProjectConfigDetailed,
  loadProjectConfig,
  SUPPORTED_LANGUAGES,
  validateProjectConfig,
} from '../project/config.js';
import { getIndexFreshness, type IndexFreshness } from '../project/index-freshness.js';
import { describeIndexer, getProjectReadiness, type ProjectReadiness } from '../setup/project-readiness.js';
import { reindexConfiguredProject } from '../project/project-reindex.js';
import {
  chosenSetupOptions,
  describeReindex,
  renderProjectSetupReport,
  runProjectSetup,
  setupChoices,
  type ProjectSetupOptions,
} from '../setup/project-setup.js';
import { promptSetupChecklist } from '../setup/setup-wizard.js';
import { installSkills } from '../setup/setup.js';
import {
  buildAutomatedSuppressionDecision,
  describeSuppressionWrite,
  writeSuppressionFile,
} from '../project/suppression-writer.js';
import { formatUninstallReport, runUninstall } from '../setup/uninstall.js';
import { architectureStop, readHookInput } from './architecture-stop-hook.js';

// Commands that change something or describe the installation. Commands that
// answer questions about a project live under runtime/query-commands.
const SUPPORTED_LANGUAGE_SET = new Set<SupportedLanguage>(SUPPORTED_LANGUAGES);

export const handleArchitectureStopHook = dbCommand(({ db }) => {
  console.log(JSON.stringify(architectureStop(db, readHookInput())));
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
  if (json) return printJson('reindex', [], opts, result);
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
  if (booleanOptionValue(opts, 'json')) return printJson('status', [], opts, report);
  const { projectRoot, dbPath, freshness, stats, leftOut = [] } = report;
  console.log(`Project:  ${projectRoot}`);
  console.log(`Index:    ${dbPath}`);
  renderFreshness(freshness);
  if (freshness.incomplete?.length)
    console.log(
      `Missing:  ${freshness.incomplete.map(({ language }) => language).join(', ')} (scip-query doctor says why)`,
    );
  for (const { language, files, of } of leftOut)
    console.log(
      `Left out: ${language}: ${files.length} of ${count(of, 'file')}, such as ${files[0]}. ` +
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

function renderFreshness({ state, reason, remedy, lastRefresh }: IndexFreshness): void {
  console.log(`State:    ${state}. ${reason}${remedy ? ` ${remedy}` : ''}`);
  if (lastRefresh) {
    const { trigger, startedAt, durationMs, indexedFiles, removedFiles } = lastRefresh;
    const removed = removedFiles ? `, ${removedFiles} removed` : '';
    console.log(
      `Updated:  ${startedAt} by ${trigger.detail ?? trigger.kind} ` +
        `(${count(indexedFiles, 'file')} indexed${removed}, ${(durationMs / 1000).toFixed(1)}s)`,
    );
  }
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
    printJson('doctor', [], opts, { projectRoot, ok, configDiagnostics, readiness, freshness });
  else {
    console.log(`Doctor: ${ok ? 'OK' : 'needs attention'}`);
    for (const { level, path, message } of configDiagnostics) console.log(`${level.toUpperCase()} ${path}: ${message}`);
    renderReadiness(readiness);
    renderFreshness(freshness);
    // What has no indexer is said above.
    const runnable = new Set(readiness.indexers.filter((one) => one.runnable).map(({ language }) => language));
    for (const { language, reason } of freshness.incomplete ?? [])
      if (runnable.has(language)) console.log(`Missing:  ${language}: ${reason}`);
  }
  process.exitCode = ok ? 0 : 1;
}

function renderReadiness({ languages, indexers, checkers, gitAvailable }: ProjectReadiness): void {
  console.log(`Languages: ${languages.join(', ') || 'none detected'}`);
  for (const indexer of indexers) console.log(`Indexer:  ${describeIndexer(indexer)}`);
  if (checkers.length > 0) console.log(`Checkers: ${checkers.join(', ')}, which cleanup-plan --verify runs`);
  if (!gitAvailable) console.log('Git:      not a Git checkout, so review, diff-impact and co-change have no history');
}

export function handleInstallSkills(): void {
  const { installed, alreadyLinked, pruned, skipped } = installSkills();
  if (installed.length + alreadyLinked.length + skipped.length === 0)
    throw new Error('Found no agent to install the skill for: the home folder has no .claude, .codex or .agents.');
  const counts = [
    `${installed.length} installed`,
    `${alreadyLinked.length} there already`,
    ...(pruned.length > 0 ? [`${pruned.length} old removed`] : []),
    ...(skipped.length > 0 ? [`${skipped.length} left alone`] : []),
  ];
  console.log(`\n${counts.join(', ')}. Agents see a new skill when they start.`);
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
    printJson('config-validate', [], opts, { diagnostics });
  } else if (diagnostics.length === 0) {
    console.log('Config OK.');
  } else {
    for (const diagnostic of diagnostics) {
      console.log(`${diagnostic.level.toUpperCase()} ${diagnostic.path}: ${diagnostic.message}`);
    }
  }
  if (diagnostics.some((diagnostic) => diagnostic.level === 'error')) process.exitCode = 1;
}

export const handleSuppress = dbCommand(({ db, args, opts }) => {
  const id = String(args[0]);
  const reason = stringOptionValue(opts, 'reason')?.trim();
  if (!reason) throw new Error('Say with --reason why the finding does not call for a change.');
  const finding = findingWithId(db, id, stringOptionValue(opts, 'base'));
  if (!finding)
    throw new Error(`There is no finding ${JSON.stringify(id)}. health --full and review --full print the id of each.`);
  const { projectRoot } = db.config;
  const suppression = {
    id,
    check: finding.rule,
    reason,
    expiresAt: stringOptionValue(opts, 'expiresAt'),
    decision: buildAutomatedSuppressionDecision(
      projectRoot,
      stringOptionValue(opts, 'reasonCode') ?? 'accepted',
      new Set([...finding.sites.map(({ file }) => `source:${file}`), ...stringArrayOptionValue(opts, 'evidence')]),
      reason,
      () => db.generation.identity,
    ),
  };
  if (suppression.expiresAt && !(Date.parse(suppression.expiresAt) > Date.now()))
    throw new Error(`--expires-at is a date in the future, such as 2030-01-31, not ${suppression.expiresAt}.`);
  const result = writeSuppressionFile(projectRoot, suppression, {
    expectedRevision: stringOptionValue(opts, 'replace'),
  });
  if (booleanOptionValue(opts, 'json')) printJson('suppress', [id], opts, result);
  else for (const line of describeSuppressionWrite(result, suppression)) console.log(line);
});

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
  if (json) printJson('setup', [], opts, report);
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
  const { verdict } = evaluateSetupAgentResult(result);
  if (verdict !== 'ready') console.log('\nWhat was skipped has to be done by hand, or be out of the way first.');
  process.exitCode = verdict === 'ready' ? 0 : 1;
}

export function handleUninstall(rawOpts: unknown): void {
  const opts = commandOptions(rawOpts);
  const report = runUninstall({
    projectRoot: resolveProjectRoot(),
    global: booleanOptionValue(opts, 'global'),
    project: booleanOptionValue(opts, 'project'),
    dryRun: booleanOptionValue(opts, 'dryRun'),
  });
  if (booleanOptionValue(opts, 'json')) printJson('uninstall', [], opts, report);
  else
    for (const line of formatUninstallReport(report, { verbose: booleanOptionValue(opts, 'verbose') }))
      console.log(line);
}
