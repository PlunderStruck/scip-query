import * as queries from '../../queries/index.js';
import { resolveFile } from '../../queries/internal/file-resolution.js';
import type { ScipDatabase } from '../../storage/db.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { stringArg } from '../command-kit/command-execution.js';
import { listQueryCommand } from '../command-kit/query-command-builders.js';

/** Says which file a name or a symbol was taken for. */
function resolvedFileBefore(db: ScipDatabase, asked: string): void {
  const file = resolveFile(db, asked);
  if (file !== asked) console.log(`${file}:\n`);
}

function dependencyText(row: queries.DepResult): string {
  return row.relation === 'import' ? row.relativePath : `${row.relativePath}  (no import; uses its symbols indirectly)`;
}

export const dependencyCommandDescriptors: CommandDescriptor[] = [
  listQueryCommand(
    {
      id: 'deps',
      command: 'deps <file>',
      group: 'Find your way',
      description: 'The files of the project that a file depends on',
      examples: ['scip-query deps src/api.ts'],
    },
    {
      query: ({ db, args }) => queries.deps(db, stringArg(args, 0)),
      emptyMessage: (rows, { db, args }) =>
        rows.length === 0
          ? `${resolveFile(db, stringArg(args, 0))} depends on no other file of this project.`
          : undefined,
      before: (_rows, { db, args }) => resolvedFileBefore(db, stringArg(args, 0)),
      format: dependencyText,
    },
  ),
  listQueryCommand(
    {
      id: 'rdeps',
      command: 'rdeps <file>',
      group: 'Find your way',
      description: 'The files of the project that depend on a file',
      examples: ['scip-query rdeps src/api.ts'],
    },
    {
      query: ({ db, args }) => queries.rdeps(db, stringArg(args, 0)),
      emptyMessage: (rows, { db, args }) =>
        rows.length === 0 ? `No file of this project depends on ${resolveFile(db, stringArg(args, 0))}.` : undefined,
      before: (_rows, { db, args }) => resolvedFileBefore(db, stringArg(args, 0)),
      format: dependencyText,
    },
  ),
];
