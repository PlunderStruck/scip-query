import * as queries from '../../queries/index.js';
import { resolveFile } from '../../queries/internal/file-resolution.js';
import type { ScipDatabase } from '../../storage/db.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { agentContract, doc } from '../command-kit/command-spec-builders.js';
import { stringArg } from '../command-kit/command-execution.js';
import { listQueryCommand } from '../command-kit/query-command-builders.js';
import { directNavigationQueryCommandDescriptors } from './direct-navigation.js';
import { systemCommandDescriptor } from './system.js';

/** Says which file a name or a symbol was taken for. */
function resolvedFileBefore(db: ScipDatabase, asked: string): void {
  const file = resolveFile(db, asked);
  if (file !== asked) console.log(`${file}:\n`);
}

function dependencyText(row: queries.DepResult): string {
  return row.relation === 'import' ? row.relativePath : `${row.relativePath}  (no import; uses its symbols indirectly)`;
}

export const navigationQueryCommandDescriptors: CommandDescriptor[] = [
  ...directNavigationQueryCommandDescriptors,
  listQueryCommand({
    id: 'deps',
    command: 'deps <file>',
    description: 'Files this file depends on (internal)',
    agent: agentContract(
      'Which internal files does this file depend on?',
      'dependency file paths',
      ['file'],
      'complete',
    ),
    docs: doc('Navigation'),
    query: ({ db, args }) => queries.deps(db, stringArg(args, 0)),
    emptyMessage: ({ db, args }) => `${resolveFile(db, stringArg(args, 0))} depends on no other file of this project.`,
    before: (_rows, { db, args }) => resolvedFileBefore(db, stringArg(args, 0)),
    format: dependencyText,
  }),
  listQueryCommand({
    id: 'rdeps',
    command: 'rdeps <file>',
    description: 'Files that depend on this file/module',
    agent: agentContract(
      'Which internal files depend on this file?',
      'reverse-dependency file paths',
      ['file'],
      'complete',
    ),
    docs: doc('Navigation'),
    query: ({ db, args }) => queries.rdeps(db, stringArg(args, 0)),
    emptyMessage: ({ db, args }) => `No file of this project depends on ${resolveFile(db, stringArg(args, 0))}.`,
    before: (_rows, { db, args }) => resolvedFileBefore(db, stringArg(args, 0)),
    format: dependencyText,
  }),
  systemCommandDescriptor,
];
