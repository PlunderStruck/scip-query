import { readFileSync } from 'node:fs';
import { isEngineSource } from '../../platform/engine.js';
import { resolveGitCommit } from '../../platform/git-worktree.js';
import { changesSince } from '../../queries/health/base-facts.js';
import * as queries from '../../queries/index.js';
import type { ScipDatabase } from '../../storage/db.js';

/** What Claude Code and Codex read from a hook that runs when the agent wants to stop. */
interface StopHookOutput {
  /** Sends the agent back to work, with the reason. */
  decision?: 'block';
  reason?: string;
  /** Tells the person, and lets the agent stop. */
  systemMessage?: string;
}

/**
 * Sends an agent back once when its changes break the declared architecture.
 * One that cannot repair it may stop the next time, and a check that fails
 * itself never holds anybody up. Both are told to the person.
 */
export function architectureStop(db: ScipDatabase, input: string): StopHookOutput {
  let problem: string | undefined;
  try {
    problem = architectureProblem(db);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { systemMessage: `scip-query could not check the architecture: ${reason}` };
  }
  if (problem === undefined) return {};
  return askedBefore(input) ? { systemMessage: problem } : { decision: 'block', reason: problem };
}

function architectureProblem(db: ScipDatabase): string | undefined {
  const { projectRoot } = db.config;
  const changed = changesSince(projectRoot, resolveGitCommit(projectRoot, 'HEAD')).all;
  if (changed.includes('.scipquery.json') && changed.some(isEngineSource))
    return (
      'The rules in .scipquery.json changed together with the code they are for. ' +
      'Keep a change of the rules apart, or ask whether it is wanted.'
    );
  if (!changed.some(isEngineSource)) return undefined;
  const findings = queries.architectureFindingIdentities(queries.architecture(db));
  if (findings.length === 0) return undefined;
  return (
    'The code no longer keeps to the architecture declared in .scipquery.json:\n' +
    `${findings.map((finding) => `- ${decodeURIComponent(finding)}`).join('\n')}\n` +
    'Run scip-query architecture for the imports behind it. Change the code, not the rules.'
  );
}

/** Whether the agent is stopping again after a hook sent it back. */
function askedBefore(input: string): boolean {
  try {
    return (JSON.parse(input) as { stop_hook_active?: unknown }).stop_hook_active === true;
  } catch {
    return false;
  }
}

export function readHookInput(): string {
  try {
    return process.stdin.isTTY ? '' : readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}
