import { count } from '../../domain/wording.js';
import * as queries from '../../queries/index.js';
import { resolveFile } from '../../symbols/target.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { rowLimit, queryCommand, stringArg, type CommandContext } from '../command-kit/command-execution.js';
import { option } from '../command-kit/command-spec-builders.js';
import { FILES, fewFiles } from './file-tree.js';
import { titled } from '../command-kit/render.js';

const FULL = option('--full', `Print every file, not the first ${FILES}`);

/** Which files it found, those without an import apart. */
function dependencyLines(
  rows: readonly queries.DepResult[],
  { db, args, opts }: CommandContext,
  { found, nothing }: { found: (file: string, files: string) => string; nothing: (file: string) => string },
): string[] {
  const file = resolveFile(db, stringArg(args, 0));
  if (rows.length === 0) return [nothing(file)];
  const limit = rowLimit(opts, FILES);
  const pathsOf = (indirect: boolean): string[] =>
    rows.filter(({ relation }) => (relation !== 'import') === indirect).map(({ relativePath }) => relativePath);
  return [
    found(file, count(rows.length, 'file')),
    ...fewFiles(pathsOf(false), limit),
    ...titled('Without an import, through a re-export or an inferred type:', fewFiles(pathsOf(true), limit)),
  ];
}

export const dependencyCommandDescriptors: CommandDescriptor[] = [
  queryCommand(
    {
      id: 'deps',
      command: 'deps <file>',
      group: 'Find your way',
      description: 'The files of the project that a file depends on',
      options: [FULL],
      examples: ['scip-query deps src/api.ts'],
    },
    {
      query: ({ db, args }) => queries.deps(db, stringArg(args, 0)),
      text: (rows, ctx) =>
        dependencyLines(rows, ctx, {
          found: (file, files) => `${file} depends on ${files}`,
          nothing: (file) => `${file} depends on no other file of this project.`,
        }),
    },
  ),
  queryCommand(
    {
      id: 'rdeps',
      command: 'rdeps <file>',
      group: 'Find your way',
      description: 'The files of the project that depend on a file',
      options: [FULL],
      examples: ['scip-query rdeps src/api.ts'],
    },
    {
      query: ({ db, args }) => queries.rdeps(db, stringArg(args, 0)),
      text: (rows, ctx) =>
        dependencyLines(rows, ctx, {
          found: (file, files) => `${file} is used by ${files}`,
          nothing: (file) => `No file of this project depends on ${file}.`,
        }),
    },
  ),
];
