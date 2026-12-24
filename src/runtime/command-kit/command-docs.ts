import { COMMAND_GROUPS, type CommandDescriptor, type CommandOption } from './command-descriptor-types.js';
import { JSON_FILE_OPTION, withJsonOptions } from './command-spec-builders.js';

/** `docs/COMMAND_REFERENCE.md`, written from the commands themselves so that it cannot say what they do not do. */
export function renderCommandReferenceMarkdown(descriptors: readonly CommandDescriptor[]): string {
  const lines = [
    '# Command reference',
    '',
    '<!-- Written by `npm run docs:commands`. Do not edit. -->',
    '',
    'Every command, as `scip-query <command> --help` shows it.',
    '[What to ask when](AGENT_GUIDE.md) says which one answers which question, and',
    '[JSON output](CLI_JSON_OUTPUT.md) what the JSON looks like.',
    '',
    `Every command but ${names(descriptors.filter((descriptor) => descriptor.group && !printsJson(descriptor)))} also takes:`,
    '',
    ...optionTable([...withJsonOptions(), JSON_FILE_OPTION]),
  ];
  for (const group of COMMAND_GROUPS) {
    lines.push(`## ${group}`, '');
    for (const descriptor of descriptors) if (descriptor.group === group) lines.push(...commandSection(descriptor));
  }
  return lines.join('\n');
}

function commandSection({ command, description, options = [], examples = [] }: CommandDescriptor): string[] {
  return [
    `### \`${command}\``,
    '',
    `${description}.`,
    '',
    ...optionTable(options.filter(({ flags }) => !withJsonOptions().some((shared) => shared.flags === flags))),
    ...(examples.length > 0 ? ['```bash', ...examples, '```', ''] : []),
  ];
}

const optionTable = (options: readonly CommandOption[]): string[] =>
  options.length === 0
    ? []
    : [
        '| Option | What it does |',
        '| --- | --- |',
        ...options.map(
          ({ flags, description }) => `| \`${cell(flags)}\` | ${cell(description).replaceAll('<', '&lt;')} |`,
        ),
        '',
      ];

const printsJson = ({ options = [] }: CommandDescriptor): boolean => options.some(({ flags }) => flags === '--json');

const names = (descriptors: readonly CommandDescriptor[]): string =>
  descriptors
    .map(({ id }) => `\`${id}\``)
    .join(', ')
    .replace(/, (?=[^,]*$)/, ' and ');

const cell = (text: string): string => text.replaceAll('|', '\\|');
