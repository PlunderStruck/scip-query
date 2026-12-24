import { SUPPRESSION_REASON_CODES } from '../../domain/config-types.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { collectValues, option, parsePositiveInteger, withJsonOptions } from '../command-kit/command-spec-builders.js';
import { cleanupCommandDescriptors } from '../query-commands/cleanup.js';
import { contextCommandDescriptor } from '../query-commands/context.js';
import { directNavigationCommandDescriptors } from '../query-commands/direct-navigation.js';
import { architectureCommandDescriptor } from '../query-commands/architecture.js';
import { callGraphCommandDescriptor, cyclesCommandDescriptor } from '../query-commands/graph.js';
import { healthCommandDescriptor, reviewCommandDescriptor } from '../query-commands/health.js';
import { impactCommandDescriptors } from '../query-commands/impact.js';
import { dependencyCommandDescriptors } from '../query-commands/navigation.js';
import { similarCommandDescriptor } from '../query-commands/similar.js';
import { systemCommandDescriptor } from '../query-commands/system.js';
import * as handlers from './command-handlers.js';

/** Every command, in the order the help lists them. */
export const commandDescriptors: readonly CommandDescriptor[] = [
  systemCommandDescriptor,
  ...directNavigationCommandDescriptors,
  callGraphCommandDescriptor,
  ...dependencyCommandDescriptors,

  contextCommandDescriptor,
  ...impactCommandDescriptors,
  reviewCommandDescriptor,

  healthCommandDescriptor,
  similarCommandDescriptor,
  ...cleanupCommandDescriptors,
  cyclesCommandDescriptor,
  architectureCommandDescriptor,

  {
    id: 'setup',
    command: 'setup',
    group: 'Index and setup',
    description: 'Everything at once: skills for agents, project instructions, an index, and what is still missing',
    options: withJsonOptions([
      option('--guided', 'Ask what to do, which it also does in a terminal without --yes'),
      option('--yes', 'Do what is recommended without asking'),
      option('--no-skills', 'Leave the skills out, which belong to the user and not to the project'),
      option('--install-missing', 'Also install missing indexers, at reviewed versions'),
    ]),
    examples: ['scip-query setup', 'scip-query setup --yes --install-missing'],
    handler: handlers.handleSetup,
  },
  {
    id: 'reindex',
    command: 'reindex',
    group: 'Index and setup',
    description: 'Update the index now; every query also does this itself',
    options: withJsonOptions([
      option('-l, --language <lang>', 'Index only this language; can be repeated', collectValues, []),
      option('--force', 'Rebuild everything instead of updating what changed'),
      option('--allow-partial', 'Also write the index when a language fails'),
      option('--trust-project-tools', 'Allow indexers installed inside this project'),
      option('--install-missing', 'Install missing indexers, at reviewed versions'),
      option('--indexer-concurrency <n>', 'Languages to index at the same time', parsePositiveInteger),
    ]),
    examples: ['scip-query reindex', 'scip-query reindex --force'],
    handler: handlers.handleReindex,
  },
  {
    id: 'status',
    command: 'status',
    group: 'Index and setup',
    description: 'Whether the index is up to date, when it was updated, and what it leaves out',
    options: withJsonOptions(),
    handler: handlers.handleStatus,
  },
  {
    id: 'doctor',
    command: 'doctor',
    group: 'Index and setup',
    description: 'What is wrong with the configuration, the indexers or the index',
    options: withJsonOptions(),
    handler: handlers.handleDoctor,
  },
  {
    id: 'init',
    command: 'init',
    group: 'Index and setup',
    description: 'Create a .scipquery.json for this project',
    handler: handlers.handleInit,
  },
  {
    id: 'config-validate',
    command: 'config-validate',
    group: 'Index and setup',
    description: 'Check .scipquery.json and the recorded suppressions',
    options: withJsonOptions(),
    handler: handlers.handleConfigValidate,
  },
  {
    id: 'suppress',
    command: 'suppress <id>',
    group: 'Index and setup',
    description: 'Accept a finding of health or review, with a reason, in .scipquery/suppressions',
    options: withJsonOptions([
      option('--reason <text>', 'Why the finding does not call for a change (required)'),
      option('--reason-code <code>', `The kind of reason (default accepted): ${SUPPRESSION_REASON_CODES.join(', ')}`),
      option(
        '--evidence <kind:referent>',
        'What else shows it, such as config:package.json; can be repeated',
        collectValues,
        [],
      ),
      option('--base <ref>', 'For a finding of review --base: the same commit'),
      option('--expires-at <iso>', 'Until this date'),
      option('--replace <revision>', 'Replace the earlier decision that has this revision'),
    ]),
    examples: [
      'scip-query suppress complexity:src/parse.ts:parse --reason "One branch per token; splitting it hides the grammar"',
    ],
    handler: handlers.handleSuppress,
  },
  {
    id: 'setup-agent',
    command: 'setup-agent',
    group: 'Index and setup',
    description: 'Write how to use scip-query into AGENTS.md and CLAUDE.md',
    handler: handlers.handleSetupAgent,
  },
  {
    id: 'install-skills',
    command: 'install-skills',
    group: 'Index and setup',
    description: 'Install the skills for Claude Code, Codex and other agents',
    handler: handlers.handleInstallSkills,
  },
  {
    id: 'uninstall',
    command: 'uninstall',
    group: 'Index and setup',
    description: 'Remove the skills, or what setup wrote into this project',
    options: withJsonOptions([
      option('--global', 'Remove the skills'),
      option('--project', 'Remove what it wrote into AGENTS.md and CLAUDE.md'),
      option('--dry-run', 'Only say what would be removed'),
      option('--verbose', 'Also list the skills of others that stay'),
    ]),
    examples: ['scip-query uninstall --dry-run', 'scip-query uninstall --project'],
    handler: handlers.handleUninstall,
  },
  {
    id: 'hook-architecture-stop',
    command: 'hook-architecture-stop',
    description: 'Internal: lets an agent stop only when the architecture rules still hold',
    handler: handlers.handleArchitectureStopHook,
  },
];
