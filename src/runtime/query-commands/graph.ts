import { count } from '../../domain/wording.js';
import * as queries from '../../queries/index.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  queryCommand,
  rowLimit,
  stringArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { commonFolder, fewFiles, more } from './file-tree.js';
import { displayPathRange, sections, titled } from '../command-kit/render.js';
import { calleeRows, callerRows, hasMaybe, MAYBE } from './call-edges.js';
import { failIfUnknown, nothingAbout, symbolNotice, withSymbolResolutionJson } from './symbol-resolution.js';

/** Circles printed before `--full`. */
const CIRCLES = 10;

export const cyclesCommandDescriptor: CommandDescriptor = queryCommand(
  {
    id: 'cycles',
    command: 'cycles',
    group: 'Clean up',
    description: 'Files that import each other in a circle, with the shortest way around and its import lines',
    options: [
      option('-s, --scope <path>', 'Only circles with a file at or below this path'),
      option('--include-tests', 'Also circles with tests, fixtures and benchmarks'),
      option('--full', 'Also circles that do nothing while modules load, and every file of each'),
    ],
    examples: ['scip-query cycles'],
  },
  {
    query: ({ db, opts }) =>
      queries.cycles(db, {
        scope: stringOptionValue(opts, 'scope'),
        includeTests: booleanOptionValue(opts, 'includeTests'),
      }),
    toJson: linesFromOne,
    text: (found, { opts }) => {
      const full = booleanOptionValue(opts, 'full');
      const load = found.filter(({ kind }) => kind === 'load');
      const others = found.filter(({ kind }) => kind !== 'load');
      if (found.length === 0) return ['No files depend on each other in a circle.'];
      const limit = full ? Infinity : CIRCLES;
      const quiet =
        'only through type imports, import(), require() or uses of symbols, which do nothing while modules load';
      return sections(
        [
          load.length > 0
            ? `${count(load.length, 'circle')} of files that import each other while modules load, largest first`
            : 'No files import each other in a circle while modules load.',
          ...load.slice(0, limit).flatMap((one) => circleRows(one, full)),
          ...more(load.length - limit, 'circle'),
        ],
        full
          ? titled(
              `${others.length} more ${quiet}`,
              others.flatMap((one) => circleRows(one, full)),
            )
          : others.length > 0
            ? [`${others.length} more ${quiet} (--full)`]
            : [],
      );
    },
  },
);

/** `3 files in src/: a.ts:1 → b.ts:4 → a.ts` */
function circleRows({ files, steps }: queries.DependencyCycle, full: boolean): string[] {
  const folder = commonFolder(files);
  const names = steps.map(
    ({ from, line }) => `${from.slice(folder.length)}${line === undefined ? '' : `:${line + 1}`}`,
  );
  const around = [...names, steps[0]!.from.slice(folder.length)].join(' → ');
  const larger = files.length > steps.length;
  return [
    `  ${files.length} files${folder ? ` in ${folder}` : ''}${larger ? ', the shortest way around' : ''}: ${around}`,
    ...(larger && full ? fewFiles(files, Infinity, '    ') : []),
  ];
}

/** Callers and callees printed before `--full`. */
const EDGES = 60;

export const callGraphCommandDescriptor: CommandDescriptor = queryCommand(
  {
    id: 'call-graph',
    command: 'call-graph <symbol>',
    group: 'Find your way',
    description: 'What calls a function and what it calls, with the line of each call',
    options: [option('--full', `Print every row, not the first ${EDGES}`)],
    examples: ['scip-query call-graph parseConfig'],
  },
  {
    query: ({ db, args }) => queries.callGraph(db, stringArg(args, 0)),
    toJson: (result, { db, args }) => withSymbolResolutionJson(db, stringArg(args, 0), result, 'callGraph'),
    after: (_result, { db, args }) => failIfUnknown(db, stringArg(args, 0)),
    text: (result, { db, args, opts }) => {
      if (!result) return [nothingAbout(db, stringArg(args, 0), 'Symbol not found.')];
      const { shortName, file, startLine, endLine, callers, callees } = result;
      const limit = rowLimit(opts, EDGES);
      const place = displayPathRange(file, startLine, endLine);
      const files = new Set(callers.map((edge) => edge.file)).size;
      return [
        ...symbolNotice(db, stringArg(args, 0)),
        `${shortName}  ${place}`,
        ...(callers.length > 0
          ? [`Used by ${callers.length} in ${count(files, 'file')}`, ...callerRows(callers, limit)]
          : ['Nothing in the project calls it.']),
        ...titled(`Calls ${callees.length}, first at line`, calleeRows(callees, limit)),
        ...(hasMaybe([...callers, ...callees]) ? [MAYBE] : []),
      ];
    },
  },
);
