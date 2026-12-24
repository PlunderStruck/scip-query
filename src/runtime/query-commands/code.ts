import { count } from '../../domain/wording.js';
import { code, type CodeResult, type SourceCode } from '../../queries/navigation/code.js';
import { outline, type OutlineNode } from '../../queries/navigation/outline.js';
import type { ScipDatabase } from '../../storage/db.js';
import { nothingFits } from '../../symbols/symbol-lookup.js';
import { queryCommand, rowLimit, stringArrayArg } from '../command-kit/command-execution.js';
import { option } from '../command-kit/command-spec-builders.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayLine, displayPathRange, sections } from '../command-kit/render.js';
import { declarationRows } from './declaration-rows.js';
import { more } from './file-tree.js';
import { placeNotice } from './symbol-resolution.js';

/** Lines of source printed before `--full`. */
const LINES = 400;
/** Fewer lines than this show too little of something long. */
const FEW_LINES = 20;
/** Declarations printed instead of source that is too long. */
const DECLARATIONS = 150;

export const codeCommandDescriptor = queryCommand<CodeResult>(
  {
    id: 'code',
    command: 'code <what...>',
    group: 'Find your way',
    description: 'The source of functions, types and other declarations by their names, or of lines',
    options: [option('--full', `Print everything whole, also beyond ${LINES} lines`)],
    examples: ['scip-query code parseRequest Store.load', "scip-query code '/api/pay' src/web.ts:10-40"],
  },
  {
    query: ({ db, args }) => code(db, stringArrayArg(args, 0)),
    toJson: linesFromOne,
    text: ({ sources, missing }, { db, opts }) => {
      let room = rowLimit(opts, LINES);
      return sections(
        ...sources.map((source) => {
          const rows = sourceRows(db, source, Math.max(room, FEW_LINES));
          room -= rows.length;
          return [...placeNotice(db, source.asked, source), ...rows];
        }),
        missing.map((one) => nothingFits(db, one)),
      );
    },
    after: ({ missing }) => {
      if (missing.length > 0) process.exitCode = 1;
    },
  },
);

/** Source with its line numbers. When it is too long, what it declares, or else its first lines. */
function sourceRows(db: ScipDatabase, { symbol, name, file, startLine, endLine, source }: SourceCode, room: number) {
  const lines = source.split('\n');
  const place = displayPathRange(file, startLine, endLine);
  const title = symbol === null && name.startsWith(file) ? place : `${name}  ${place}`;
  const numbered = lines.slice(0, room).map((text, index) => `${displayLine(startLine + index)}  ${text}`);
  if (lines.length <= room) return [title, ...numbered];
  const inside = name === file ? outline(db, file) : membersOf(outline(db, file), symbol);
  if (inside.length === 0) return [title, ...numbered, ...more(lines.length - room, 'line')];
  return [
    `${title}  (${count(lines.length, 'line')}, too long to print. What it declares; ask for one by its name or lines, or for all with --full)`,
    ...declarationRows(inside, DECLARATIONS, name),
  ];
}

function membersOf(nodes: readonly OutlineNode[], symbol: string | null): readonly OutlineNode[] {
  for (const node of nodes) {
    const found = symbol !== null && node.symbol === symbol ? node.children : membersOf(node.children, symbol);
    if (found.length > 0) return found;
  }
  return [];
}
