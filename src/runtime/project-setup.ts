import type { ProjectConfig, SupportedLanguage } from '../domain/types.js';
import type { IndexerDependencyStatus } from '../platform/indexer-toolchain.js';
import type { ReindexResult } from '../reindex/index.js';
import { getIndexerConfig } from '../reindex/indexers.js';
import { isEngineLanguage } from '../reindex/engine.js';
import { tryInstallIndexer } from '../reindex/install.js';
import { setupAgent, type SetupAgentResult } from './agent-setup.js';
import { resolveCliProjectContext, type CliProjectContext } from './cli-context.js';
import {
  configureProjectLanguages,
  ensureProjectCollaborationDomain,
  validateProjectConfig,
  type ConfigDiagnostic,
} from './config.js';
import { describeIndexer, getProjectReadiness, type ProjectReadiness } from './project-readiness.js';
import { reindexConfiguredProject } from './project-reindex.js';
import { installSkills } from './setup.js';
import type { SetupWizardChoice } from './setup-wizard.js';

export interface ProjectSetupOptions {
  /** Index only these languages from now on. */
  languages?: readonly SupportedLanguage[];
  agentGuidance?: boolean;
  skills?: boolean;
  /** Install missing language indexers. */
  installIndexers?: boolean;
  onStatus?: (message: string) => void;
}

export interface ProjectSetupStep {
  id: 'config' | 'skills' | 'indexers' | 'index' | 'agent-guidance';
  label: string;
  status: 'ok' | 'warn' | 'skipped' | 'failed';
  message: string;
  details: string[];
}

export interface ProjectSetupReport {
  projectRoot: string;
  dbPath: string;
  verdict: 'ready' | 'partial' | 'blocked';
  steps: ProjectSetupStep[];
  /** What setup changed, by who shares it. */
  changes: { repository: string[]; user: string[] };
  readiness: ProjectReadiness;
  reindex: ReindexResult | null;
}

/** What an interactive setup asks about. */
export function setupChoices(readiness: ProjectReadiness, hasGuidance: boolean): SetupWizardChoice[] {
  const missing = readiness.indexers.filter((indexer) => !indexer.runnable);
  return [
    ...readiness.languages.map((language) => ({
      id: `language:${language}`,
      scope: 'project' as const,
      label: `Index ${language}`,
      selected: true,
    })),
    {
      id: 'agent-guidance',
      scope: 'project',
      label: `${hasGuidance ? 'Update' : 'Create'} agent guidance in AGENTS.md and CLAUDE.md`,
      selected: hasGuidance,
    },
    { id: 'skills', scope: 'user', label: 'Install agent skills', selected: true },
    ...(missing.length
      ? [
          {
            id: 'install-indexers',
            scope: 'user' as const,
            label: `Install missing indexers (${missing.map((indexer) => indexer.binaryLabel).join(', ')})`,
            selected: true,
          },
        ]
      : []),
  ];
}

export function chosenSetupOptions(readiness: ProjectReadiness, selected: ReadonlySet<string>): ProjectSetupOptions {
  return {
    languages: readiness.languages.filter((language) => selected.has(`language:${language}`)),
    agentGuidance: selected.has('agent-guidance'),
    skills: selected.has('skills'),
    installIndexers: selected.has('install-indexers'),
  };
}

/** Configure a project, install what it needs, index it and tell its agents about scip-query. */
export async function runProjectSetup(options: ProjectSetupOptions = {}): Promise<ProjectSetupReport> {
  const context = resolveCliProjectContext();
  const { projectRoot } = context;
  const setup = new Setup(context, options);
  const config = setup.configure();
  setup.skills();
  let readiness = getProjectReadiness(projectRoot, config);
  setup.indexers(readiness);
  if (options.installIndexers) readiness = getProjectReadiness(projectRoot, config);
  const reindex = await setup.index(config, readiness.languages);
  await setup.agentGuidance();
  return {
    projectRoot,
    dbPath: context.paths.dbPath,
    verdict: verdict(setup.steps),
    steps: setup.steps,
    changes: setup.changes,
    readiness,
    reindex,
  };
}

class Setup {
  readonly steps: ProjectSetupStep[] = [];
  readonly changes: ProjectSetupReport['changes'] = { repository: [], user: [] };

  constructor(
    private readonly context: CliProjectContext,
    private readonly options: ProjectSetupOptions,
  ) {}

  /** The project's config, with an identity and the chosen languages. A broken one is reported and left alone. */
  configure(): ProjectConfig {
    const { projectRoot } = this.context;
    let { config } = this.context;
    let diagnostics = validateProjectConfig(config, { projectRoot });
    let failure: string | undefined;
    if (!diagnostics.some(isError))
      try {
        const domain = ensureProjectCollaborationDomain(projectRoot, config);
        const languages = this.options.languages
          ? configureProjectLanguages(projectRoot, domain.config, this.options.languages)
          : undefined;
        if (domain.changed || languages?.changed) this.changes.repository.push(domain.configPath);
        config = languages?.config ?? domain.config;
        diagnostics = validateProjectConfig(config, { projectRoot });
      } catch (error) {
        failure = errorMessage(error);
      }
    this.step('config', 'Project config', {
      status: failure || diagnostics.some(isError) ? 'failed' : diagnostics.length ? 'warn' : 'ok',
      message: failure ?? (diagnostics.length ? `${diagnostics.length} problem(s) in the config.` : 'OK.'),
      details: diagnostics.map(({ level, path, message }) => `${level.toUpperCase()} ${path}: ${message}`),
    });
    return config;
  }

  skills(): void {
    if (this.options.skills === false) return this.skip('skills', 'Agent skills', 'Not wanted.');
    const { installed, alreadyLinked, pruned, skipped } = installSkills({ quiet: true });
    this.changes.user.push(...installed);
    this.step('skills', 'Agent skills', {
      status: skipped.length ? 'warn' : 'ok',
      message: `${installed.length} installed, ${alreadyLinked.length} already there.`,
      details: [...pruned.map((entry) => `Removed ${entry}`), ...skipped.map((entry) => `Skipped ${entry}`)],
    });
  }

  indexers({ languages, indexers }: ProjectReadiness): void {
    if (!languages.length)
      return this.step('indexers', 'Languages', { status: 'failed', message: 'Found no supported language.' });
    const messages: string[] = [];
    const blocked = indexers.filter((indexer) => !indexer.runnable && !this.install(indexer, messages));
    const install = this.options.installIndexers ? '' : ' To install them, run: scip-query setup --install-missing';
    this.step('indexers', 'Languages', {
      status: blocked.length ? 'warn' : 'ok',
      message: blocked.length
        ? `Cannot index ${blocked.map((indexer) => indexer.language).join(', ')}.${install}`
        : `Can index ${languages.join(', ')}.`,
      details: [...messages, ...blocked.map(describeIndexer)],
    });
  }

  private install({ language, binaryLabel, installed }: IndexerDependencyStatus, messages: string[]): boolean {
    if (!this.options.installIndexers || installed || isEngineLanguage(language)) return false;
    const done = tryInstallIndexer(getIndexerConfig(language), (message) => messages.push(message));
    if (done) this.changes.user.push(binaryLabel);
    return done;
  }

  async index(config: ProjectConfig, languages: readonly SupportedLanguage[]): Promise<ReindexResult | null> {
    if (!languages.length || this.steps.some((step) => step.id === 'config' && step.status === 'failed')) {
      this.skip('index', 'Index', languages.length ? 'The config has errors.' : 'Nothing to index.');
      return null;
    }
    try {
      const result = await reindexConfiguredProject(this.context.projectRoot, config, this.context.paths, {
        allowPartial: true,
        installMissing: this.options.installIndexers,
        trigger: { kind: 'setup', detail: 'scip-query setup' },
        onStatus: this.options.onStatus,
      });
      this.step('index', 'Index', {
        status: result.skipped.length ? 'warn' : 'ok',
        message: describeReindex(result),
        details: result.skipped.map(({ language, reason }) => `Skipped ${language}: ${reason}`),
      });
      return result;
    } catch (error) {
      this.step('index', 'Index', { status: 'failed', message: errorMessage(error) });
      return null;
    }
  }

  async agentGuidance(): Promise<void> {
    if (this.options.agentGuidance === false) return this.skip('agent-guidance', 'Agent guidance', 'Not wanted.');
    let result: SetupAgentResult;
    try {
      result = await setupAgent(this.context.projectRoot);
    } catch (error) {
      return this.step('agent-guidance', 'Agent guidance', { status: 'failed', message: errorMessage(error) });
    }
    this.changes.repository.push(...result.written);
    this.step('agent-guidance', 'Agent guidance', {
      status: result.skipped.length ? 'warn' : 'ok',
      message: `${result.written.length} written, ${result.unchanged.length} already there.`,
      details: result.skipped.map(({ target, reason }) => `Skipped ${target}: ${reason}`),
    });
  }

  private step(
    id: ProjectSetupStep['id'],
    label: string,
    { status, message, details = [] }: Pick<ProjectSetupStep, 'status' | 'message'> & { details?: string[] },
  ): void {
    this.steps.push({ id, label, status, message, details });
  }

  private skip(id: ProjectSetupStep['id'], label: string, message: string): void {
    this.step(id, label, { status: 'skipped', message });
  }
}

/** A step the user did not want does not make the setup incomplete. */
function verdict(steps: readonly ProjectSetupStep[]): ProjectSetupReport['verdict'] {
  if (steps.some((step) => step.status === 'failed')) return 'blocked';
  return steps.some((step) => step.status === 'warn') ? 'partial' : 'ready';
}

export function describeReindex({ outcome, languages, indexedFiles, removedFiles, durationMs }: ReindexResult): string {
  const seconds = `${(durationMs / 1000).toFixed(1)}s`;
  if (outcome === 'unchanged') return `The index already matches the current files (${seconds}).`;
  const removed = removedFiles ? `, removed ${removedFiles}` : '';
  return `Indexed ${indexedFiles} file(s)${removed} in ${seconds} (${languages.join(', ')}).`;
}

export function renderProjectSetupReport({ projectRoot, verdict, steps, changes }: ProjectSetupReport): void {
  console.log(`scip-query setup: ${verdict}\nProject: ${projectRoot}\n`);
  for (const { status, label, message, details } of steps) {
    console.log(`  ${status.toUpperCase()} ${label}: ${message}`);
    for (const detail of details) console.log(`    ${detail}`);
  }
  if (changes.repository.length)
    console.log(`\nChanged in the repository (commit these): ${changes.repository.join(', ')}`);
  if (changes.user.length) console.log(`\nInstalled for your user: ${changes.user.join(', ')}`);
}

const isError = (diagnostic: ConfigDiagnostic) => diagnostic.level === 'error';

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
