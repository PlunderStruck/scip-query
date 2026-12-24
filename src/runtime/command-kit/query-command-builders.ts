import { render } from '../render.js';
import type { CommandDescriptor } from './command-descriptor-types.js';
import {
  reportCommand,
  sectionedReportCommand,
  type CommandContext,
  type ReportCommandSpec,
  type SectionedReportCommandSpec,
} from './command-execution.js';
import { withJsonOptions } from './command-spec-builders.js';

type Metadata = Omit<CommandDescriptor, 'handler'>;

/** A command that prints one row per result. */
export function listQueryCommand<Row>(
  metadata: Metadata,
  {
    format,
    ...spec
  }: Omit<ReportCommandSpec<readonly Row[]>, 'commandName' | 'render'> & {
    format: (row: Row, ctx: CommandContext) => string;
  },
): CommandDescriptor {
  return {
    ...metadata,
    options: withJsonOptions(metadata.options),
    handler: reportCommand({
      ...spec,
      commandName: metadata.id,
      render: (rows, ctx) => render.list(rows, (row) => format(row, ctx)),
    }),
  };
}

export function sectionedQueryCommand<Result>(
  metadata: Metadata,
  spec: Omit<SectionedReportCommandSpec<Result>, 'commandName'>,
): CommandDescriptor {
  return {
    ...metadata,
    options: withJsonOptions(metadata.options),
    handler: sectionedReportCommand({ ...spec, commandName: metadata.id }),
  };
}
