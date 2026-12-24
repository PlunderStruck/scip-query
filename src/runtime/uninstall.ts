import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { removeAgentSetup, type RemoveAgentSetupResult } from './agent-setup.js';
import { uninstallSkills, type UninstallSkillsResult } from './setup.js';

export interface ProjectUninstallResult {
  agentSetup: RemoveAgentSetupResult;
  left: string[];
}

export interface UninstallReport {
  dryRun: boolean;
  global?: UninstallSkillsResult;
  project?: ProjectUninstallResult;
}

export function formatUninstallReport(report: UninstallReport, opts: { verbose?: boolean } = {}): string[] {
  const lines: string[] = [];
  const prefix = report.dryRun ? 'would ' : '';

  if (report.global) appendGlobalUninstallReport(lines, report.global, prefix, opts.verbose);
  if (report.project) appendProjectUninstallReport(lines, report.project, prefix);

  const removed = (report.global?.removed.length ?? 0) + (report.project?.agentSetup.removed.length ?? 0);
  if (removed === 0) {
    lines.push(report.dryRun ? 'No scip-query-owned files would be removed.' : 'No scip-query-owned files removed.');
  }
  return lines;
}

function appendGlobalUninstallReport(
  lines: string[],
  report: UninstallSkillsResult,
  prefix: string,
  verbose: boolean | undefined,
): void {
  for (const target of report.removed) lines.push(`  ${prefix}remove: ${target}`);
  if (verbose) {
    for (const target of report.left) lines.push(`  left: ${target}`);
  } else if (report.left.length > 0) {
    const noun = report.left.length === 1 ? 'entry' : 'entries';
    lines.push(`  left: ${report.left.length} unrelated global skill ${noun} (use --verbose to list)`);
  }
  for (const skip of report.skipped) lines.push(`  skip: ${skip}`);
}

function appendProjectUninstallReport(lines: string[], report: ProjectUninstallResult, prefix: string): void {
  for (const target of report.agentSetup.removed) lines.push(`  ${prefix}remove: ${target}`);
  for (const target of report.agentSetup.unchanged) lines.push(`  ok: ${target} (no managed block)`);
  for (const skip of report.agentSetup.skipped) lines.push(`  skip: ${skip.target} — ${skip.reason}`);
  for (const target of report.left) lines.push(`  left: ${target}`);
}

export interface UninstallOptions {
  projectRoot: string;
  /** The skills in the home folder. */
  global?: boolean;
  /** What setup wrote into the project. */
  project?: boolean;
  dryRun?: boolean;
  homeDir?: string;
}

/** Removes one of the two. Only a dry run may look at both, and does when neither is named. */
export function runUninstall({ projectRoot, dryRun = false, homeDir, ...named }: UninstallOptions): UninstallReport {
  const both = !named.global && !named.project;
  if (!dryRun && (both || (named.global && named.project)))
    throw new Error(
      'Say what to remove: --global for the skills, or --project for what setup wrote into this project. ' +
        'uninstall --dry-run shows both and removes nothing.',
    );
  return {
    dryRun,
    ...((both || named.global) && { global: uninstallSkills({ dryRun, homeDir }) }),
    ...((both || named.project) && { project: uninstallProject(projectRoot, { dryRun }) }),
  };
}

function uninstallProject(projectRoot: string, opts: { dryRun?: boolean } = {}): ProjectUninstallResult {
  return {
    agentSetup: removeAgentSetup(projectRoot, { dryRun: opts.dryRun }),
    left: projectFilesLeftInPlace(projectRoot),
  };
}

function projectFilesLeftInPlace(projectRoot: string): string[] {
  return [
    ['.scipquery.json', join(projectRoot, '.scipquery.json')],
    ['.scipquery/suppressions/ (repository records)', join(projectRoot, '.scipquery', 'suppressions')],
    ['docs/scip-query/', join(projectRoot, 'docs', 'scip-query')],
  ]
    .filter(([, path]) => existsSync(path))
    .map(([label]) => label);
}
