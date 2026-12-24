import { count } from '../../domain/wording.js';
import * as queries from '../../queries/index.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, withJsonOptions } from '../command-kit/command-spec-builders.js';
import { booleanOptionValue, reportCommand, stringArg, stringOptionValue } from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { nameInFile } from '../../domain/scip-symbol.js';
import { displayLine } from '../command-kit/render.js';
import { sectionedQueryCommand } from '../command-kit/query-command-builders.js';
import {
  failIfUnknown,
  symbolResolutionBefore,
  symbolResolutionEmptyMessage,
  withSymbolResolutionJson,
} from './symbol-resolution.js';

/** Files listed per circle before `--full`. */
const CIRCLE_FILES = 12;

const handleCycles = reportCommand({
  commandName: 'cycles',
  query: ({ db, opts }) => queries.cycles(db, { scope: stringOptionValue(opts, 'scope') }),
  emptyMessage: (found) => (found.length === 0 ? 'No files depend on each other in a circle.' : undefined),
  toJson: linesFromOne,
  render: (found, { opts }) => {
    const full = booleanOptionValue(opts, 'full');
    const load = found.filter(({ kind }) => kind === 'load');
    const others = found.filter(({ kind }) => kind !== 'load');
    console.log(
      load.length > 0
        ? `${count(load.length, 'circle')} of files that import each other while modules load:`
        : 'No files import each other in a circle while modules load.',
    );
    for (const cycle of load) printCycle(cycle, full);
    if (others.length === 0) return;
    console.log(
      `\n${others.length} more ${full ? 'exist' : 'exist, listed with --full,'} only through type imports, import(), require() or uses of symbols, which do nothing while modules load${full ? ':' : '.'}`,
    );
    if (full) for (const cycle of others) printCycle(cycle, full);
  },
});

function printCycle({ files, steps }: queries.DependencyCycle, full: boolean): void {
  console.log(
    files.length > steps.length ? `\n  ${files.length} files; the shortest way around:` : `\n  ${files.length} files:`,
  );
  for (const { from, to, line } of steps) console.log(`    ${from}${line === undefined ? '' : `:${line + 1}`} → ${to}`);
  if (files.length === steps.length) return;
  const shown = full ? files : files.slice(0, CIRCLE_FILES);
  console.log(
    `    all: ${shown.join(', ')}${shown.length < files.length ? `, … ${files.length - shown.length} more` : ''}`,
  );
}

type CallEdge = NonNullable<ReturnType<typeof queries.callGraph>>['callers'][number];

function edgeName(edge: CallEdge): string {
  return edge.symbol === edge.file ? edge.shortName : nameInFile(edge.symbol);
}

function callerText(edge: CallEdge): string {
  const place = edge.line === undefined ? edge.file : `${edge.file}:${displayLine(edge.line)}`;
  return `  ${place}  ${edgeName(edge)}${callQualifier(edge)}`;
}

function calleeText(edge: CallEdge): string {
  const at = edge.line === undefined ? '' : ` at line ${displayLine(edge.line)}`;
  return `  ${edge.file}  ${edgeName(edge)}${at}${callQualifier(edge)}`;
}

/** Says what a row does not prove; a plain compiler-bound call needs no note. */
function callQualifier(edge: CallEdge): string {
  if (edge.evidenceSource === 'scip-declaration')
    return '  [through an interface or base class; may run another implementation]';
  if (edge.relationship === 'reference-candidate') return '  [uses it without calling it here]';
  return edge.interaction ? `  [${edge.interaction}]` : '';
}

export const cyclesCommandDescriptor: CommandDescriptor = {
  id: 'cycles',
  command: 'cycles',
  group: 'Clean up',
  description: 'Files that import each other in a circle, with the shortest way around and its import lines',
  options: withJsonOptions([
    option('-s, --scope <path>', 'Only circles with a file whose path contains this'),
    option('--full', 'Also circles that do nothing while modules load, and every file of each'),
  ]),
  examples: ['scip-query cycles'],
  handler: handleCycles,
};

export const callGraphCommandDescriptor: CommandDescriptor = sectionedQueryCommand(
  {
    id: 'call-graph',
    command: 'call-graph <symbol>',
    group: 'Find your way',
    description: 'What calls a function and what it calls, with the line of each call',
    examples: ['scip-query call-graph parseConfig'],
  },
  {
    query: ({ db, args }) => queries.callGraph(db, stringArg(args, 0)),
    emptyMessage: (result, { db, args }) =>
      result ? undefined : symbolResolutionEmptyMessage(db, stringArg(args, 0), 'Symbol not found.'),
    before: (result, { db, args }) => {
      if (!result) return;
      symbolResolutionBefore(db, stringArg(args, 0));
      console.log(`Symbol: ${result.shortName}\n`);
    },
    toJson: (result, { db, args }) => withSymbolResolutionJson(db, stringArg(args, 0), result, 'callGraph'),
    after: (_result, { db, args }) => failIfUnknown(db, stringArg(args, 0)),
    sections: (result) =>
      result
        ? [
            { title: `CALLERS (${result.callers.length})`, rows: result.callers.map(callerText) },
            { title: `CALLEES (${result.callees.length})`, rows: result.callees.map(calleeText) },
            {
              title: 'COVERAGE',
              rows: [
                `  ${result.coverage.scope}`,
                ...result.coverage.blindSpots.map((blindSpot) => `  Blind spot: ${blindSpot}`),
              ],
            },
          ]
        : [],
  },
);
