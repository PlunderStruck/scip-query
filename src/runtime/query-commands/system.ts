import { count } from '../../domain/wording.js';
import { system, type SystemPart } from '../../queries/navigation/system.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option } from '../command-kit/command-spec-builders.js';
import { booleanOptionValue, optionalStringArg, queryCommand } from '../command-kit/command-execution.js';
import { fewNames, more } from './file-tree.js';

/** Parts, and dependencies of each, printed before `--full`. */
const PARTS = 40;
const LINKS = 5;

export const systemCommandDescriptor: CommandDescriptor = queryCommand(
  {
    id: 'system',
    command: 'system [folder]',
    group: 'Find your way',
    description: 'The parts of a project or folder, and which part depends on which',
    options: [option('--full', `Print every part and dependency, not the ${PARTS} and ${LINKS} largest`)],
    examples: ['scip-query system', 'scip-query system src/queries'],
  },
  {
    query: ({ db, args }) => system(db, optionalStringArg(args, 0)),
    text: ({ of, basis, files, parts }, { opts }) => {
      const full = booleanOptionValue(opts, 'full');
      const largest = [...parts].sort((left, right) => right.files - left.files).slice(0, full ? undefined : PARTS);
      const shown = parts.filter((part) => largest.includes(part));
      const alone = shown.filter(({ dependsOn, usedBy }) => dependsOn.length + usedBy.length === 0);
      return [
        `${of ?? 'The project'}: ${count(files, 'code file')} in ${count(parts.length, 'part')}, by ${basis === 'boundaries' ? 'declared boundaries' : 'folders'}`,
        'Part, files → what it depends on, with the number of file pairs',
        ...shown.filter((part) => !alone.includes(part)).map((part) => partRow(part, full ? Infinity : LINKS)),
        ...(alone.length > 0
          ? [`  Connected to nothing: ${alone.map(({ name, files: size }) => `${name} ${size}`).join(', ')}`]
          : []),
        ...more(parts.length - shown.length, 'smaller part'),
      ];
    },
  },
);

const partRow = ({ name, files, dependsOn, usedBy }: SystemPart, limit: number): string =>
  `  ${name} ${files}` +
  (dependsOn.length > 0
    ? ` → ${fewNames(
        dependsOn.map((link) => `${link.name} ${link.files}`),
        limit,
      )}`
    : '') +
  (usedBy.length > 0 ? `; used by ${count(usedBy.length, 'part')}` : '');
