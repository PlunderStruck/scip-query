import { Option, type Command } from 'commander';
import { sanitizeTerminalLine } from '../../platform/terminal-output.js';
import type { CommandDescriptor, CommandOption } from '../command-kit/command-descriptor-types.js';

export function registerCommandDescriptors(program: Command, descriptors: readonly CommandDescriptor[]): void {
  for (const descriptor of descriptors) {
    const command = program.command(descriptor.command, { hidden: descriptor.group === undefined });
    command.description(descriptor.description);
    if (descriptor.examples?.length)
      command.addHelpText('after', `\nExamples:\n${descriptor.examples.map((example) => `  ${example}\n`).join('')}`);
    for (const option of descriptor.options ?? []) command.addOption(commanderOption(option));
    command.action(async (...args: unknown[]) => {
      try {
        if (command.optsWithGlobals()['jsonOutput'] !== undefined) askForJson(command, descriptor);
        await descriptor.handler(...args);
      } catch (error) {
        console.error(`error: ${sanitizeTerminalLine(error instanceof Error ? error.message : String(error))}`);
        if (process.env['SCIP_QUERY_DEBUG'] !== undefined && error instanceof Error) console.error(error.stack);
        process.exitCode = 1;
      }
    });
  }
}

/** `--json-output` stands before the command as often as after it, and says by itself that JSON is wanted. */
function askForJson(command: Command, { id, options }: CommandDescriptor): void {
  if (!options?.some(({ flags }) => flags === '--json')) throw new Error(`${id} has no JSON output.`);
  command.setOptionValue('json', true);
}

function commanderOption({ flags, description, parser, defaultValue, implies }: CommandOption): Option {
  const option = new Option(flags, description);
  if (parser) option.argParser(parser);
  if (defaultValue !== undefined) option.default(defaultValue);
  if (implies) option.implies(implies);
  return option;
}
