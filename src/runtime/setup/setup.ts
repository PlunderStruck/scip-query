import { existsSync, mkdirSync, symlinkSync, readlinkSync, unlinkSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { homedir, platform } from 'node:os';
import { packageFolder } from '../../platform/package.js';

const IS_WINDOWS = platform() === 'win32';
const SKILLS_SOURCE = join(packageFolder, 'skills');
export const BUILTIN_SKILLS = ['scip-query'] as const;

interface InstallSkillsResult {
  installed: string[];
  skipped: string[];
  alreadyLinked: string[];
  pruned: string[];
}

export interface UninstallSkillsResult {
  removed: string[];
  left: string[];
  skipped: string[];
}

/**
 * Links the skill into the folder of each agent that is installed: ~/.claude, ~/.codex and ~/.agents.
 * A link follows the package when it is updated.
 */
export function installSkills(opts: { homeDir?: string } = {}): InstallSkillsResult {
  const result: InstallSkillsResult = { installed: [], skipped: [], alreadyLinked: [], pruned: [] };
  const folders = skillFolders(opts.homeDir).filter((folder) => existsSync(dirname(folder)));
  if (folders.length === 0)
    throw new Error('Found no agent to install the skill for: the home folder has no .claude, .codex or .agents.');
  for (const folder of folders) {
    mkdirSync(folder, { recursive: true });
    pruneStaleOwnedSkillLinks(folder, result);
    for (const skill of BUILTIN_SKILLS) installSkillLink(folder, skill, result);
  }
  return result;
}

export function describeSkills({ installed, alreadyLinked, pruned, skipped }: InstallSkillsResult): string[] {
  return [
    ...installed.map((entry) => `Installed ${entry}`),
    ...alreadyLinked.map((entry) => `Already there: ${entry}`),
    ...pruned.map((entry) => `Removed ${entry}, which is no skill of scip-query any more`),
    ...skipped.map((entry) => `Left alone: ${entry}`),
    ...(installed.length > 0 ? ['Agents see a new skill when they start.'] : []),
  ];
}

const skillFolders = (homeDir?: string): string[] => {
  const home = homeDir ?? process.env.SCIP_QUERY_SKILLS_HOME ?? homedir();
  return ['.claude', '.codex', '.agents'].map((agent) => join(home, agent, 'skills'));
};

/** Updates only links of this package. Folders and links to anything else stay. */
function installSkillLink(folder: string, skill: string, result: InstallSkillsResult): void {
  const source = join(SKILLS_SOURCE, skill);
  const target = join(folder, skill);
  const entry = `${toolNameForTarget(folder)}/${skill}`;
  if (!existsSync(source)) return void result.skipped.push(`${entry} (missing in this installation)`);
  const linked = linkTarget(target);
  if (linked === undefined && existsSync(target)) return void result.skipped.push(`${entry} (not a link)`);
  if (linked === resolve(source)) return void result.alreadyLinked.push(entry);
  if (linked !== undefined && !isOwnLink(linked)) return void result.skipped.push(`${entry} (a link to elsewhere)`);
  if (linked !== undefined) unlinkSync(target);
  // A junction needs no administrator on Windows.
  symlinkSync(source, target, IS_WINDOWS ? 'junction' : 'dir');
  result.installed.push(entry);
}

function pruneStaleOwnedSkillLinks(folder: string, result: InstallSkillsResult): void {
  const shipped = new Set<string>(BUILTIN_SKILLS);
  for (const name of readdirSync(folder)) {
    if (shipped.has(name)) continue;
    const linked = linkTarget(join(folder, name));
    if (linked === undefined || !isOwnLink(linked)) continue;
    unlinkSync(join(folder, name));
    result.pruned.push(`${toolNameForTarget(folder)}/${name}`);
  }
}

/** Where a link goes, also one to something that is gone. */
function linkTarget(path: string): string | undefined {
  try {
    return resolve(dirname(path), readlinkSync(path));
  } catch {
    return undefined;
  }
}

export function uninstallSkills(opts: { dryRun?: boolean; homeDir?: string } = {}): UninstallSkillsResult {
  const result: UninstallSkillsResult = { removed: [], left: [], skipped: [] };
  for (const folder of skillFolders(opts.homeDir)) {
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder))
      uninstallSkillEntry(join(folder, name), `${toolNameForTarget(folder)}/${name}`, opts, result);
  }
  return result;
}

function uninstallSkillEntry(
  target: string,
  entry: string,
  { dryRun }: { dryRun?: boolean },
  result: UninstallSkillsResult,
): void {
  const linked = linkTarget(target);
  if (linked === undefined) return void result.left.push(`${entry} (not a link)`);
  if (!isOwnLink(linked)) return void result.left.push(`${entry} (a link to elsewhere)`);
  result.removed.push(entry);
  if (dryRun) return;
  try {
    unlinkSync(target);
  } catch (error) {
    result.skipped.push(`${entry} (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** A link into this package, or into a copy of it that is gone, as after a change of the Node.js version. */
const isOwnLink = (target: string): boolean =>
  isPathInside(target, SKILLS_SOURCE) ||
  (/[\\/]scip-query[\\/]skills[\\/][^\\/]+$/u.test(target) && !existsSync(target));

function isPathInside(path: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function toolNameForTarget(targetDir: string): string {
  if (targetDir.includes('.codex')) return 'Codex';
  if (targetDir.includes('.agents')) return 'Agents';
  return 'Claude';
}

/** What npm shows after installing the package. */
export function postinstall(): void {
  console.log(
    "scip-query is installed. Run 'scip-query setup' in a repository to index it and tell your agents about it.",
  );
}
