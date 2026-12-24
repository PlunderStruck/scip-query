import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { cleanupQueryCommandDescriptors } from '../query-commands/cleanup.js';
import { coreQueryCommandDescriptors } from '../query-commands/core.js';
import { graphQueryCommandDescriptors } from '../query-commands/graph.js';
import { impactQueryCommandDescriptors } from '../query-commands/impact.js';
import { navigationQueryCommandDescriptors } from '../query-commands/navigation.js';
import { contextCommandDescriptor } from '../query-commands/context.js';
import { similarCommandDescriptor } from '../query-commands/similar.js';

const queryCommandOrder = [
  'refs',
  'deps',
  'rdeps',
  'system',
  'dead',
  'outline',
  'cycles',
  'architecture',
  'call-graph',
  'similar',
  'diff-impact',
  'affected',
  'cleanup-plan',
  'co-change',
  'context',
  'code',
] as const;

const queryCommandFamilies = [
  coreQueryCommandDescriptors,
  navigationQueryCommandDescriptors,
  graphQueryCommandDescriptors,
  cleanupQueryCommandDescriptors,
  impactQueryCommandDescriptors,
  [contextCommandDescriptor, similarCommandDescriptor],
];

const familyDescriptors = queryCommandFamilies.flat();
const QUERY_COMMANDS_BY_ID = new Map(familyDescriptors.map((descriptor) => [descriptor.id, descriptor]));

for (const descriptor of familyDescriptors) {
  if (!queryCommandOrder.includes(descriptor.id as (typeof queryCommandOrder)[number])) {
    throw new Error(`Query command descriptor is not ordered: ${descriptor.id}`);
  }
}

export const orderedQueryCommandDescriptors: CommandDescriptor[] = queryCommandOrder.map((id) =>
  queryCommandDescriptor(id),
);

function queryCommandDescriptor(id: string): CommandDescriptor {
  const descriptor = QUERY_COMMANDS_BY_ID.get(id);
  if (!descriptor) throw new Error(`Unknown query command descriptor: ${id}`);
  return descriptor;
}
