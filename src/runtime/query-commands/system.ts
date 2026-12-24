import { system, type SystemLink } from '../../queries/navigation/system.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { agentContract, doc, option } from '../command-kit/command-spec-builders.js';
import { booleanOptionValue, optionalStringArg } from '../command-kit/command-execution.js';
import { sectionedQueryCommand } from '../command-kit/query-command-builders.js';

/** Dependencies printed per part before `--full`. */
const LINKS = 5;

export const systemCommandDescriptor: CommandDescriptor = sectionedQueryCommand({
  id: 'system',
  command: 'system [folder]',
  description: 'The parts of a project or folder, and which part depends on which',
  agent: agentContract(
    'How is this project or folder divided, and what depends on what?',
    'declared boundaries or folders with their file counts, and the file dependencies between them',
    [],
    'complete',
    'repository',
  ),
  options: [option('--full', `Print every dependency instead of the ${LINKS} largest`)],
  docs: doc('Navigation', ['scip-query system', 'scip-query system src/queries']),
  query: ({ db, args }) => system(db, optionalStringArg(args, 0)),
  sections: ({ of, basis, files, parts }, { opts }) => {
    const limit = booleanOptionValue(opts, 'full') ? Infinity : LINKS;
    const kind = basis === 'boundaries' ? 'declared boundaries' : 'folders';
    return [
      {
        title: `${of ?? 'The project'}: ${files} code file(s) in ${parts.length} part(s), by ${kind}. Numbers after a name count dependent file pairs.`,
        rows: parts.flatMap(({ name, files: size, dependsOn, usedBy }) => [
          `  ${name}  ${size} file(s)`,
          ...linkRow('depends on', dependsOn, limit),
          ...linkRow('used by', usedBy, limit),
        ]),
      },
    ];
  },
});

function linkRow(label: string, links: readonly SystemLink[], limit: number): string[] {
  if (links.length === 0) return [];
  const names = links.slice(0, limit).map(({ name, files }) => `${name} ${files}`);
  const omitted = links.length - names.length;
  return [`    ${label.padEnd(10)}  ${names.join(', ')}${omitted > 0 ? `, … ${omitted} more` : ''}`];
}
