import type { Command } from 'commander';
import { COMMAND_GROUPS, type CommandDescriptor } from '../command-kit/command-descriptor-types.js';

/** `scip-query --help`: every command under its heading. */
export function renderRootCommandHelp(program: Command, descriptors: readonly CommandDescriptor[]): string {
  const options: [string, string][] = [
    ...program.options.map(({ flags, description }): [string, string] => [flags, description]),
    ['-h, --help', 'Show this, or with a command its options and examples'],
  ];
  return [
    `Usage: ${program.name()} <command> [options]`,
    '',
    program.description(),
    ...COMMAND_GROUPS.flatMap((group) => [
      '',
      `${group}:`,
      ...columns(
        descriptors.filter((one) => one.group === group).map(({ command, description }) => [command, description]),
      ),
    ]),
    '',
    'Options:',
    ...columns(options),
    '',
  ].join('\n');
}

function columns(rows: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(...rows.map(([first]) => first.length));
  return rows.map(([first, second]) => `  ${first.padEnd(width)}  ${second}`);
}
