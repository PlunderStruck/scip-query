import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findingWithId } from '../../queries/health/find-finding.js';
import {
  booleanOptionValue,
  commandOptions,
  dbCommand,
  stringArrayOptionValue,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { printJson } from '../command-kit/json-output.js';
import { resolveCliProjectContext, resolveProjectRoot } from '../project/cli-context.js';
import {
  buildAutomatedSuppressionDecision,
  describeSuppressionWrite,
  writeSuppressionFile,
} from '../project/suppression-writer.js';
import { describeExamination, examineProject } from '../setup/doctor.js';
import { getProjectReadiness } from '../setup/project-readiness.js';
import {
  chosenSetupOptions,
  renderProjectSetupReport,
  runProjectSetup,
  setupChoices,
  type ProjectSetupOptions,
} from '../setup/project-setup.js';
import { promptSetupChecklist } from '../setup/setup-wizard.js';
import { describeSkills, installSkills } from '../setup/setup.js';
import { formatUninstallReport, runUninstall } from '../setup/uninstall.js';
import { architectureStop, readHookInput } from './architecture-stop-hook.js';

// Commands that change something or describe the installation. Commands that
// answer questions about a project live under runtime/query-commands.

export const handleArchitectureStopHook = dbCommand(({ db }) => {
  console.log(JSON.stringify(architectureStop(db, readHookInput())));
});

export async function handleDoctor(rawOpts: unknown): Promise<void> {
  const opts = commandOptions(rawOpts);
  const json = booleanOptionValue(opts, 'json');
  const trustProjectTools = booleanOptionValue(opts, 'trustProjectTools');
  const rebuild = booleanOptionValue(opts, 'rebuild') || trustProjectTools;
  const report = await examineProject(
    rebuild ? { trustProjectTools, ...(!json && { onStatus: console.log }) } : undefined,
  );
  if (json) printJson('doctor', [], opts, report);
  else for (const line of describeExamination(report)) console.log(line);
  process.exitCode = report.ok ? 0 : 1;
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
  if (booleanOptionValue(opts, 'global')) return setUpForUser(opts);
  const json = booleanOptionValue(opts, 'json');
  const silent = json || booleanOptionValue(opts, 'yes') || !process.stdin.isTTY || !process.stdout.isTTY;
  const options = silent ? { installIndexers: booleanOptionValue(opts, 'installMissing') } : await askForSetupOptions();
  const report = await runProjectSetup({ ...options, ...(!json && { onStatus: console.log }) });
  if (json) printJson('setup', [], opts, report);
  else renderProjectSetupReport(report);
  process.exitCode = report.verdict === 'blocked' ? 1 : 0;
}

function setUpForUser(opts: ReturnType<typeof commandOptions>): void {
  const skills = installSkills();
  if (booleanOptionValue(opts, 'json')) return printJson('setup', [], opts, { skills });
  for (const line of describeSkills(skills)) console.log(line);
}

async function askForSetupOptions(): Promise<ProjectSetupOptions> {
  const { projectRoot, config } = resolveCliProjectContext();
  const readiness = getProjectReadiness(projectRoot, config);
  const hasGuidance = ['AGENTS.md', 'CLAUDE.md'].some((name) => existsSync(join(projectRoot, name)));
  return chosenSetupOptions(readiness, await promptSetupChecklist(setupChoices(readiness, hasGuidance)));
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
