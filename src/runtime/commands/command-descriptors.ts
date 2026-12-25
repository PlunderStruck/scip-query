import { SUPPRESSION_REASON_CODES } from '../../domain/config-types.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { collectValues, option, withJsonOptions } from '../command-kit/command-spec-builders.js';
import { cleanupCommandDescriptors } from '../query-commands/cleanup.js';
import { codeCommandDescriptor } from '../query-commands/code.js';
import { refsCommandDescriptor } from '../query-commands/refs.js';
import { architectureCommandDescriptor } from '../query-commands/architecture.js';
import { traceCommandDescriptor } from '../query-commands/trace.js';
import { healthCommandDescriptor, reviewCommandDescriptor } from '../query-commands/health.js';
import { similarCommandDescriptor } from '../query-commands/similar.js';
import { mapCommandDescriptor } from '../query-commands/map.js';
import * as handlers from './command-handlers.js';

/** Every command, in the order the help lists them. */
export const commandDescriptors: readonly CommandDescriptor[] = [
  mapCommandDescriptor,
  traceCommandDescriptor,
  refsCommandDescriptor,
  codeCommandDescriptor,

  reviewCommandDescriptor,

  healthCommandDescriptor,
  similarCommandDescriptor,
  ...cleanupCommandDescriptors,
  architectureCommandDescriptor,

  {
    id: 'setup',
    command: 'setup',
    group: 'Index and setup',
    description: 'Tell your agents about scip-query, build the index of this project, and say what is missing',
    options: withJsonOptions([
      option('--yes', 'Do what is recommended without asking, which it also does outside a terminal'),
      option('--install-missing', 'Also install missing indexers of other languages, at reviewed versions'),
      option('--global', 'Only install the skill, which tells your agents about it in every project'),
    ]),
    examples: ['scip-query setup', 'scip-query setup --yes', 'scip-query setup --global'],
    handler: handlers.handleSetup,
  },
  {
    id: 'doctor',
    command: 'doctor',
    group: 'Index and setup',
    description: 'What the index covers and leaves out, and what is wrong with it, the configuration or the indexers',
    options: withJsonOptions([
      option('--rebuild', 'First build the index anew; every query updates it by itself'),
      option('--trust-project-tools', 'Rebuild, and allow indexers installed inside this project'),
    ]),
    examples: ['scip-query doctor', 'scip-query doctor --rebuild'],
    handler: handlers.handleDoctor,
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
    id: 'uninstall',
    command: 'uninstall',
    group: 'Index and setup',
    description: 'Remove the skill, or what setup wrote into this project',
    options: withJsonOptions([
      option('--global', 'Remove the skill'),
      option('--project', 'Remove its hooks, and the notes that older versions wrote into AGENTS.md and CLAUDE.md'),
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
