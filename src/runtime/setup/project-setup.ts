import { count } from '../../domain/wording.js';
import type { ProjectConfig, SupportedLanguage } from '../../domain/types.js';
import type { IndexerDependencyStatus } from '../../platform/indexer-toolchain.js';
import type { ReindexResult } from '../../reindex/index.js';
import { getIndexerConfig } from '../../reindex/indexers.js';
import { isEngineLanguage } from '../../reindex/engine.js';
import { tryInstallIndexer } from '../../reindex/install.js';
import { filesWithOldNote, installArchitectureStopHooks, type HookSetupResult } from './agent-setup.js';
import { resolveCliProjectContext, type CliProjectContext } from '../project/cli-context.js';
import { configureProjectLanguages, validateProjectConfig, type ConfigDiagnostic } from '../project/config.js';
import { describeIndexer, getProjectReadiness, type ProjectReadiness } from './project-readiness.js';
import { reindexConfiguredProject } from '../project/project-reindex.js';
import { describeSkills, installSkills } from './setup.js';
import type { SetupWizardChoice } from './setup-wizard.js';

export interface ProjectSetupOptions {
  /** Index only these languages from now on. */
  languages?: readonly SupportedLanguage[];
  /** Link the skill for the agents of this user, unless it is `false`. */
  skills?: boolean;
  /** Have agents check the architecture rules of the project when they finish, unless it is `false`. */
  architectureHook?: boolean;
  /** Install missing language indexers. */
  installIndexers?: boolean;
  onStatus?: (message: string) => void;
}

interface ProjectSetupStep {
  id: 'config' | 'skills' | 'indexers' | 'index' | 'architecture-hook';
  label: string;
  status: 'ok' | 'warn' | 'skipped' | 'failed';
  message: string;
  details: string[];
}

interface ProjectSetupReport {
  projectRoot: string;
  dbPath: string;
  verdict: 'ready' | 'partial' | 'blocked';
  steps: ProjectSetupStep[];
  /** What setup changed, by who shares it. Git does not see what is `local`. */
  changes: { repository: string[]; local: string[]; user: string[] };
  readiness: ProjectReadiness;
  reindex: ReindexResult | null;
}

/** What an interactive setup asks about. */
export function setupChoices(readiness: ProjectReadiness, hasRules: boolean): SetupWizardChoice[] {
  const missing = readiness.indexers.filter((indexer) => !indexer.runnable);
  return [
    ...readiness.languages.map((language) => ({
      id: `language:${language}`,
      scope: 'project' as const,
      label: `Index ${language}`,
      selected: true,
    })),
    { id: 'skills', scope: 'user', label: 'Install the skill that tells your agents about scip-query', selected: true },
    ...(hasRules
      ? [
          {
            id: 'architecture-hook',
            scope: 'project' as const,
            label: 'Have agents check the architecture rules when they finish, in settings that git ignores',
            selected: true,
          },
        ]
      : []),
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
    skills: selected.has('skills'),
    architectureHook: selected.has('architecture-hook'),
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
  await setup.architectureHook();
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
  readonly changes: ProjectSetupReport['changes'] = { repository: [], local: [], user: [] };

  constructor(
    private readonly context: CliProjectContext,
    private readonly options: ProjectSetupOptions,
  ) {}

  /** The project's config, with the chosen languages. A broken one is reported and left alone. */
  configure(): ProjectConfig {
    const { projectRoot } = this.context;
    let { config } = this.context;
    let diagnostics = validateProjectConfig(config, { projectRoot });
    let failure: string | undefined;
    if (!diagnostics.some(isError))
      try {
        if (this.options.languages) {
          const chosen = configureProjectLanguages(projectRoot, config, this.options.languages);
          if (chosen.changed) this.changes.repository.push('.scipquery.json');
          config = chosen.config;
        }
        diagnostics = validateProjectConfig(config, { projectRoot });
      } catch (error) {
        failure = errorMessage(error);
      }
    this.step('config', 'Project config', {
      status: failure || diagnostics.some(isError) ? 'failed' : diagnostics.length ? 'warn' : 'ok',
      message: failure ?? (diagnostics.length ? `${count(diagnostics.length, 'problem')} in the config.` : 'OK.'),
      details: diagnostics.map(({ level, path, message }) => `${level.toUpperCase()} ${path}: ${message}`),
    });
    return config;
  }

  skills(): void {
    if (this.options.skills === false) return this.skip('skills', 'Agent skill', 'Not wanted.');
    const old = filesWithOldNote(this.context.projectRoot).map(
      (name) => `${name} has a note of an older version, with commands that are gone: scip-query uninstall --project`,
    );
    try {
      const result = installSkills();
      this.changes.user.push(...result.installed);
      this.step('skills', 'Agent skill', {
        status: result.skipped.length + old.length ? 'warn' : 'ok',
        message: `${result.installed.length} installed, ${result.alreadyLinked.length} already there.`,
        details: [...describeSkills(result), ...old],
      });
    } catch (error) {
      this.step('skills', 'Agent skill', { status: 'warn', message: errorMessage(error), details: old });
    }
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

  async architectureHook(): Promise<void> {
    if (this.options.architectureHook === false) return;
    let result: HookSetupResult;
    try {
      result = await installArchitectureStopHooks(this.context.projectRoot);
    } catch (error) {
      return this.step('architecture-hook', 'Architecture hook', { status: 'failed', message: errorMessage(error) });
    }
    const { written, unchanged, skipped } = result;
    // A project without rules has nothing to check.
    if (written.length + unchanged.length + skipped.length === 0) return;
    this.changes.local.push(...written);
    this.step('architecture-hook', 'Architecture hook', {
      status: skipped.length ? 'warn' : 'ok',
      message: `${written.length} written, ${unchanged.length} already there.`,
      details: skipped.map(({ target, reason }) => `Skipped ${target}: ${reason}`),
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

function describeReindex({ outcome, languages, indexedFiles, removedFiles, durationMs }: ReindexResult): string {
  const seconds = `${(durationMs / 1000).toFixed(1)}s`;
  if (outcome === 'unchanged') return `The index already matches the current files (${seconds}).`;
  const removed = removedFiles ? `, removed ${removedFiles}` : '';
  return `Indexed ${count(indexedFiles, 'file')}${removed} in ${seconds} (${languages.join(', ')}).`;
}

export function renderProjectSetupReport({ projectRoot, verdict, steps, changes }: ProjectSetupReport): void {
  console.log(`scip-query setup: ${verdict}\nProject: ${projectRoot}\n`);
  for (const { status, label, message, details } of steps) {
    console.log(`  ${status.toUpperCase()} ${label}: ${message}`);
    for (const detail of details) console.log(`    ${detail}`);
  }
  if (changes.repository.length)
    console.log(`\nChanged in the repository (commit these): ${changes.repository.join(', ')}`);
  if (changes.local.length) console.log(`\nChanged in this folder only: ${changes.local.join(', ')}`);
  if (changes.user.length) console.log(`\nInstalled for your user: ${changes.user.join(', ')}`);
}

const isError = (diagnostic: ConfigDiagnostic) => diagnostic.level === 'error';

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
