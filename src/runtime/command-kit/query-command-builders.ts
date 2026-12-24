import type { CommandDescriptor } from './command-descriptor-types.js';
import { withJsonOption as appendJsonOption } from './command-spec-builders.js';
import { listCommand, sectionedReportCommand } from './command-execution.js';

type QueryCommandMetadata = Omit<CommandDescriptor, 'handler' | 'renderShape'>;

function withMetadataJsonOption(metadata: QueryCommandMetadata): QueryCommandMetadata {
  return { ...metadata, options: appendJsonOption(metadata.options) };
}

export function listQueryCommand<Row>({
  query,
  format,
  emptyMessage,
  heuristicLabel,
  before,
  toJson,
  coverage,
  agentResult,
  after,
  ...metadata
}: QueryCommandMetadata & Parameters<typeof listCommand<Row>>[0]): CommandDescriptor {
  const commandMetadata = withMetadataJsonOption(metadata);
  return {
    ...commandMetadata,
    renderShape: 'list',
    handler: listCommand({
      commandName: commandMetadata.id,
      query,
      format,
      emptyMessage,
      heuristicLabel,
      before,
      toJson,
      coverage,
      agentResult,
      after,
    }),
  };
}

export function sectionedQueryCommand<Result>({
  query,
  emptyMessage,
  heuristicLabel,
  sections,
  before,
  toJson,
  coverage,
  agentResult,
  after,
  ...metadata
}: QueryCommandMetadata & Parameters<typeof sectionedReportCommand<Result>>[0]): CommandDescriptor {
  const commandMetadata = withMetadataJsonOption(metadata);
  return {
    ...commandMetadata,
    renderShape: 'sectioned-report',
    handler: sectionedReportCommand({
      commandName: commandMetadata.id,
      query,
      emptyMessage,
      heuristicLabel,
      before,
      sections,
      toJson,
      coverage,
      agentResult,
      after,
    }),
  };
}
