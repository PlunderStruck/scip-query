import { count } from '../../domain/wording.js';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveIndexStoragePaths } from '../../platform/cache-layout.js';
import { readSmallArtifactText } from '../../platform/bounded-file.js';
import * as queries from '../../queries/index.js';
import { loadProjectConfig } from '../project/config.js';
import { getIndexFreshness } from '../project/index-freshness.js';
import { openProjectDb } from '../project/cli-context.js';
import {
  mutateTextFileRevisionAware,
  type RevisionedTextMutation,
  type RevisionedTextSnapshot,
} from '../../platform/revisioned-file.js';

const MD_BLOCK_BEGIN = '<!-- scip-query:agent-setup:begin -->';
const MD_BLOCK_END = '<!-- scip-query:agent-setup:end -->';
const LEGACY_PRE_COMMIT_MARKER = '# scip-query:agent-setup';
const LOCAL_HOOK_TARGETS = ['.codex/hooks.json', '.claude/settings.local.json'] as const;
const EXCLUDE_LABEL = '.git/info/exclude';
const EXCLUDE_BEGIN = '# scip-query:local-agent-hooks:begin';
const EXCLUDE_END = '# scip-query:local-agent-hooks:end';
const OWNED_COMMAND = 'hook-architecture-stop';

/** Something that setup left alone, and why. */
interface SkippedTarget {
  target: string;
  reason: string;
}

export interface HookSetupResult {
  written: string[];
  unchanged: string[];
  skipped: SkippedTarget[];
}

export interface RemoveAgentSetupResult {
  removed: string[];
  unchanged: string[];
  skipped: SkippedTarget[];
}

/** Files of the project in which an older version left a note for agents. It names commands that are gone. */
export const filesWithOldNote = (projectRoot: string): string[] =>
  ['AGENTS.md', 'CLAUDE.md'].filter((name) => {
    try {
      return readSmallArtifactText(join(projectRoot, name), 'agent instruction file').includes(MD_BLOCK_BEGIN);
    } catch {
      return false;
    }
  });

/** Takes out what setup wrote into a project, among it the notes in AGENTS.md and CLAUDE.md that older versions made. */
export function removeAgentSetup(projectRoot: string, opts: { dryRun?: boolean } = {}): RemoveAgentSetupResult {
  const result: RemoveAgentSetupResult = { removed: [], unchanged: [], skipped: [] };
  removeManagedBlock(projectRoot, 'AGENTS.md', opts, result);
  if (aliasesAgentsFile(projectRoot, 'CLAUDE.md')) result.unchanged.push('CLAUDE.md');
  else removeManagedBlock(projectRoot, 'CLAUDE.md', opts, result);
  removeArchitectureStopHooks(projectRoot, opts, result);
  removeLegacyPreCommitHook(projectRoot, opts, result);
  return result;
}

/** Whether this name leads to the project's AGENTS.md, by a link from either to the other. */
function aliasesAgentsFile(projectRoot: string, name: string): boolean {
  try {
    return realpathSync(join(projectRoot, name)) === realpathSync(join(projectRoot, 'AGENTS.md'));
  } catch {
    return false;
  }
}

function removeManagedBlock(
  projectRoot: string,
  name: string,
  opts: { dryRun?: boolean },
  result: RemoveAgentSetupResult,
): void {
  const path = join(projectRoot, name);
  if (opts.dryRun) {
    if (!existsSync(path)) {
      result.unchanged.push(name);
      return;
    }
    try {
      const current = readSmallArtifactText(path, 'agent instruction file');
      if (!current.includes(MD_BLOCK_BEGIN)) result.unchanged.push(name);
      else {
        removeManagedBlockText(current);
        result.removed.push(name);
      }
    } catch (error) {
      result.skipped.push({ target: name, reason: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  const mutation = mutateManagedFile(path, name, result, (snapshot) => {
    if (!snapshot.revision.exists || !snapshot.text.includes(MD_BLOCK_BEGIN)) return { kind: 'unchanged' };
    const next = removeManagedBlockText(snapshot.text);
    return next.length === 0 ? { kind: 'delete' } : { kind: 'write', text: next };
  });
  if (!mutation) return;
  if (mutation.changed) result.removed.push(name);
  else result.unchanged.push(name);
}

/** The file without the block, and otherwise as its owner wrote it. */
function removeManagedBlockText(current: string): string {
  assertManagedMarkerShape(current);
  const [before, rest] = aroundManagedBlock(current);
  const after = /(?:^|\n)$/.test(before) ? rest.replace(/^\r?\n/, '') : rest;
  if (after.trim() === '') return before.trim() === '' ? '' : before.replace(/(\r?\n)(?:\r?\n)*$/, '$1');
  return /(?:^|\n)\r?\n$/.test(before) ? before + after.replace(/^\r?\n/, '') : before + after;
}

const aroundManagedBlock = (text: string): [before: string, after: string] => [
  text.slice(0, text.indexOf(MD_BLOCK_BEGIN)),
  text.slice(text.indexOf(MD_BLOCK_END) + MD_BLOCK_END.length),
];

function assertManagedMarkerShape(current: string): 'absent' | 'present' {
  const begins = current.split(MD_BLOCK_BEGIN).length - 1;
  const ends = current.split(MD_BLOCK_END).length - 1;
  if (begins === 0 && ends === 0) return 'absent';
  if (begins === 1 && ends === 1 && current.indexOf(MD_BLOCK_BEGIN) < current.indexOf(MD_BLOCK_END)) {
    return 'present';
  }
  throw new Error('managed scip-query markers are incomplete, duplicated, or out of order');
}

function mutateManagedFile(
  path: string,
  label: string,
  result: HookSetupResult | RemoveAgentSetupResult,
  transform: (snapshot: RevisionedTextSnapshot) => RevisionedTextMutation,
): ReturnType<typeof mutateTextFileRevisionAware> | undefined {
  try {
    return mutateTextFileRevisionAware(path, transform, { maxRetries: 0 });
  } catch (error) {
    result.skipped.push({ target: label, reason: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

function removeLegacyPreCommitHook(
  projectRoot: string,
  opts: { dryRun?: boolean },
  result: RemoveAgentSetupResult,
): void {
  const label = '.git/hooks/pre-commit';
  const path = join(projectRoot, label);
  if (!existsSync(path)) {
    result.unchanged.push(label);
    return;
  }
  const current = readSmallArtifactText(path, 'pre-commit hook');
  if (!current.includes(LEGACY_PRE_COMMIT_MARKER)) {
    result.skipped.push({ target: label, reason: 'pre-commit hook is not managed by scip-query' });
    return;
  }
  if (opts.dryRun) {
    result.removed.push(label);
    return;
  }
  const mutation = mutateManagedFile(path, label, result, () => ({ kind: 'delete' }));
  if (mutation?.changed) result.removed.push(label);
}

interface CommandHook {
  type: 'command';
  command: string;
  timeout?: number;
  statusMessage?: string;
}

interface HookGroup {
  matcher?: string;
  hooks: CommandHook[];
}

interface AgentHookConfig {
  hooks?: { Stop?: HookGroup[]; [event: string]: HookGroup[] | undefined };
  [key: string]: unknown;
}

type ArchitectureHookReadiness =
  | { state: 'not-configured' }
  | { state: 'ready' }
  | { state: 'blocked'; reason: string };

interface ArchitectureHookSetupOptions {
  commandPrefix?: string;
  inspectReadiness?: (projectRoot: string) => Promise<ArchitectureHookReadiness>;
}

/** Has the agents of a project check its architecture rules when they finish, where it has some and keeps them. */
export async function installArchitectureStopHooks(
  projectRoot: string,
  options: ArchitectureHookSetupOptions = {},
): Promise<HookSetupResult> {
  const result: HookSetupResult = { written: [], unchanged: [], skipped: [] };
  const readiness = await (options.inspectReadiness ?? inspectArchitectureHookReadiness)(projectRoot);
  if (readiness.state === 'not-configured') return result;
  if (readiness.state === 'blocked') {
    result.skipped.push({ target: 'architecture Stop hook', reason: readiness.reason });
    return result;
  }

  const commandPrefix = options.commandPrefix ?? 'scip-query';
  for (const relativePath of LOCAL_HOOK_TARGETS) {
    if (isGitTracked(projectRoot, relativePath)) {
      result.skipped.push({
        target: relativePath,
        reason: 'tracked repository config; the checkout-local hook installer will not modify it',
      });
      continue;
    }
    mutateHookFile(join(projectRoot, relativePath), relativePath, result, (current) =>
      mergeArchitectureStopHookConfig(current, commandPrefix),
    );
  }
  ensureLocalHookExcludes(projectRoot, result);
  return result;
}

function removeArchitectureStopHooks(
  projectRoot: string,
  options: { dryRun?: boolean } = {},
  result: RemoveAgentSetupResult,
): void {
  for (const relativePath of LOCAL_HOOK_TARGETS) {
    const path = join(projectRoot, relativePath);
    if (!existsSync(path)) continue;
    if (isGitTracked(projectRoot, relativePath)) {
      result.skipped.push({
        target: relativePath,
        reason: 'tracked repository config; the checkout-local hook remover will not modify it',
      });
      continue;
    }
    if (options.dryRun) {
      try {
        const current = parseHookConfig(path);
        if (JSON.stringify(removeArchitectureStopHookConfig(current)) !== JSON.stringify(current)) {
          result.removed.push(relativePath);
        }
      } catch (error) {
        result.skipped.push({ target: relativePath, reason: errorMessage(error) });
      }
      continue;
    }
    mutateHookFile(path, relativePath, result, removeArchitectureStopHookConfig, true);
  }
  removeLocalHookExcludes(projectRoot, result, options.dryRun);
}

async function inspectArchitectureHookReadiness(projectRoot: string): Promise<ArchitectureHookReadiness> {
  const config = loadProjectConfig(projectRoot);
  if (!config.architecture || config.architecture.boundaries.length === 0) return { state: 'not-configured' };

  const paths = resolveIndexStoragePaths(projectRoot, config);
  const freshness = await getIndexFreshness(projectRoot, config, paths);
  if (freshness.state !== 'fresh') {
    return {
      state: 'blocked',
      reason: `the index is ${freshness.state}; refresh it before installing a persistent architecture grader`,
    };
  }

  let db;
  try {
    db = openProjectDb(projectRoot);
    const findings = queries.architectureFindingIdentities(queries.architecture(db));
    if (findings.length > 0) {
      return {
        state: 'blocked',
        reason:
          `the current architecture baseline has ${count(findings.length, 'enforced violation')}; ` +
          'make the declared policy clean before installing the Stop hook',
      };
    }
    return { state: 'ready' };
  } catch (error) {
    return { state: 'blocked', reason: errorMessage(error) };
  } finally {
    db?.close();
  }
}

function mergeArchitectureStopHookConfig(config: AgentHookConfig, commandPrefix = 'scip-query'): AgentHookConfig {
  const hooks = validHooks(config.hooks);
  const stopGroups = Array.isArray(hooks.Stop) ? hooks.Stop : [];
  return {
    ...config,
    hooks: {
      ...hooks,
      Stop: [
        ...pruneOwnedHookGroups(stopGroups),
        {
          hooks: [
            {
              type: 'command',
              command: `${commandPrefix} ${OWNED_COMMAND}`,
              timeout: 120,
              statusMessage: 'Checking architecture boundaries',
            },
          ],
        },
      ],
    },
  };
}

function removeArchitectureStopHookConfig(config: AgentHookConfig): AgentHookConfig {
  const hooks = validHooks(config.hooks);
  const stopGroups = Array.isArray(hooks.Stop) ? hooks.Stop : [];
  if (!stopGroups.some(hasOwnedHook)) return config;
  const nextStop = pruneOwnedHookGroups(stopGroups);
  const nextHooks = { ...hooks };
  if (nextStop.length > 0) nextHooks.Stop = nextStop;
  else delete nextHooks.Stop;
  const next = { ...config };
  if (Object.keys(nextHooks).length > 0) next.hooks = nextHooks;
  else delete next.hooks;
  return next;
}

function validHooks(value: AgentHookConfig['hooks']): NonNullable<AgentHookConfig['hooks']> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function pruneOwnedHookGroups(groups: HookGroup[]): HookGroup[] {
  return groups.flatMap((group) => {
    if (!hasOwnedHook(group)) return [group];
    const hooks = group.hooks.filter((hook) => !isOwnedHook(hook));
    return hooks.length > 0 ? [{ ...group, hooks }] : [];
  });
}

const hasOwnedHook = (group: unknown): boolean => {
  const hooks = (group as Partial<HookGroup> | null)?.hooks;
  return Array.isArray(hooks) && hooks.some(isOwnedHook);
};

function isOwnedHook(hook: unknown): hook is CommandHook {
  if (!hook || typeof hook !== 'object') return false;
  const command = (hook as { command?: unknown }).command;
  return typeof command === 'string' && new RegExp(`(?:^|\\s)${OWNED_COMMAND}$`, 'u').test(command);
}

function mutateHookFile(
  path: string,
  label: string,
  result: HookSetupResult | RemoveAgentSetupResult,
  transform: (current: AgentHookConfig) => AgentHookConfig,
  removing = false,
): void {
  try {
    const mutation = mutateTextFileRevisionAware(path, (snapshot): RevisionedTextMutation => {
      const current = snapshot.revision.exists ? parseHookText(snapshot.text, path) : {};
      const next = transform(current);
      if (JSON.stringify(next) === JSON.stringify(current)) return { kind: 'unchanged' };
      if (removing && Object.keys(next).length === 0) return { kind: 'delete' };
      return {
        kind: 'write',
        text: `${JSON.stringify(next, null, /^[ \t]+/m.exec(snapshot.text)?.[0] ?? 2)}\n`,
        ...(!snapshot.revision.exists && { mode: 0o600 }),
      };
    });
    if (mutation.changed) {
      if ('written' in result) result.written.push(label);
      else result.removed.push(label);
    } else if (!removing) {
      result.unchanged.push(label);
    }
  } catch (error) {
    result.skipped.push({ target: label, reason: errorMessage(error) });
  }
}

function parseHookConfig(path: string): AgentHookConfig {
  return parseHookText(readSmallArtifactText(path, 'agent hook settings'), path);
}

function parseHookText(text: string, path: string): AgentHookConfig {
  const value = JSON.parse(text) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Cannot update ${path}: the hook config is not a JSON object.`);
  }
  return value as AgentHookConfig;
}

function isGitTracked(projectRoot: string, relativePath: string): boolean {
  try {
    execFileSync('git', ['-C', projectRoot, 'ls-files', '--error-unmatch', '--', relativePath], {
      stdio: 'ignore',
      timeout: 5_000,
      killSignal: 'SIGKILL',
    });
    return true;
  } catch {
    return false;
  }
}

/** Where Git keeps what only this checkout ignores, and how its patterns name a file of this project. */
function localExcludes(projectRoot: string): { path: string; patterns: string[] } | undefined {
  try {
    const [path = '', prefix = ''] = execFileSync(
      'git',
      ['-C', projectRoot, 'rev-parse', '--git-path', 'info/exclude', '--show-prefix'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000, killSignal: 'SIGKILL' },
    ).split('\n');
    return { path: resolve(projectRoot, path), patterns: LOCAL_HOOK_TARGETS.map((target) => `/${prefix}${target}`) };
  } catch {
    return undefined;
  }
}

/** The exclude file with these patterns in the block, which several projects in one repository share. */
function withExcludes(text: string, change: (patterns: string[]) => string[]): string {
  const block = new RegExp(`(\\r?\\n)?${EXCLUDE_BEGIN}([\\s\\S]*?)${EXCLUDE_END}(?:\\r?\\n)?`, 'u');
  const found = block.exec(text);
  const now = found?.[2]?.split(/\r?\n/).filter((line) => line !== '') ?? [];
  const next = change(now);
  if (next.join('\n') === now.join('\n')) return text;
  const own = text.replace(block, '');
  if (next.length === 0) return own;
  return `${own}${own === '' ? '' : own.endsWith('\n') ? '\n' : '\n\n'}${[EXCLUDE_BEGIN, ...next, EXCLUDE_END].join('\n')}\n`;
}

function changeLocalExcludes(
  projectRoot: string,
  result: HookSetupResult | RemoveAgentSetupResult,
  change: (now: string[], own: string[]) => string[],
  dryRun = false,
): boolean {
  const excludes = localExcludes(projectRoot);
  if (!excludes) return false;
  if (dryRun) {
    if (!existsSync(excludes.path)) return false;
    const text = readSmallArtifactText(excludes.path, 'Git exclude file');
    return withExcludes(text, (now) => change(now, excludes.patterns)) !== text;
  }
  const mutation = mutateManagedFile(excludes.path, EXCLUDE_LABEL, result, ({ text }) => {
    const next = withExcludes(text, (now) => change(now, excludes.patterns));
    return next === text ? { kind: 'unchanged' } : { kind: 'write', text: next, mode: 0o644 };
  });
  return mutation?.changed === true;
}

function ensureLocalHookExcludes(projectRoot: string, result: HookSetupResult): void {
  changeLocalExcludes(projectRoot, result, (now, own) => [...new Set([...now, ...own])]);
}

function removeLocalHookExcludes(projectRoot: string, result: RemoveAgentSetupResult, dryRun?: boolean): void {
  const without = (now: string[], own: string[]): string[] => now.filter((line) => !own.includes(line));
  if (changeLocalExcludes(projectRoot, result, without, dryRun)) result.removed.push(EXCLUDE_LABEL);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
