import { escapeRegExp } from '../../domain/text-pattern.js';
import { count } from '../../domain/wording.js';
import * as queries from '../../queries/index.js';
import type { ContextEdge, ContextExport, FileContext, ModuleContext, SymbolContext } from '../../queries/index.js';
import { classifyFile } from '../../domain/file-kind.js';
import { option, parsePositiveInteger } from '../command-kit/command-spec-builders.js';
import {
  numberOptionValue,
  queryCommand,
  rowLimit,
  stringArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { fewFiles, fewNames, fewRows, more } from './file-tree.js';
import { displayLine, displayPathRange, sections, titled } from '../command-kit/render.js';
import { calleeRows, callerRows, hasMaybe, MAYBE } from './call-edges.js';
import { possibleRows, relatedRows } from './related-uses.js';
import { nothingAbout, symbolNotice, withSymbolResolutionJson } from './symbol-resolution.js';

/** Rows per section, names per list and lines of source printed before `--full`. */
const ROWS = 20;
const NAMES = 40;
const SOURCE_LINES = 120;
const REACHED = 30;

export const contextCommandDescriptor = queryCommand<ReturnType<typeof queries.repositoryContext>>(
  {
    id: 'context',
    command: 'context <target>',
    group: 'Before and after a change',
    description: 'What to know before changing a symbol, file or folder: its source, who uses it and what it uses',
    options: [
      option('--impact-depth <n>', 'How many steps of indirect users to follow', parsePositiveInteger, 3),
      option('-s, --scope <path>', 'Only indirect users in files at or below this path'),
      option('--full', 'Print every row and all of the source'),
    ],
    examples: ['scip-query context parseSymbol', 'scip-query context src/service.ts', 'scip-query context src/queries'],
  },
  {
    query: ({ db, args, opts }) =>
      queries.repositoryContext(db, stringArg(args, 0), {
        impactDepth: numberOptionValue(opts, 'impactDepth'),
        scope: stringOptionValue(opts, 'scope'),
      }),
    text: (result, { db, args, opts }) => {
      const target = stringArg(args, 0);
      if (!result) return [nothingAbout(db, target, `Nothing to say about '${target}'.`)];
      const full = rowLimit(opts, 1) === Infinity;
      if (result.kind === 'symbol') return sections(symbolNotice(db, target), ...symbolSections(result, full));
      return sections(...(result.kind === 'file' ? fileSections(result, full) : moduleSections(result, full)));
    },
    toJson: (result, { db, args }) => {
      const target = stringArg(args, 0);
      if (!result || result.kind === 'symbol') return withSymbolResolutionJson(db, target, result, 'context');
      return linesFromOne({ matched: true, context: result });
    },
    after: (result) => {
      if (!result) process.exitCode = 1;
    },
  },
);

function symbolSections(context: SymbolContext, full: boolean): string[][] {
  const { name, file, startLine, endLine, callees, handedOnBy, possible, related, indirect, history } = context;
  const isUse = ({ relationship }: ContextEdge): number => Number(relationship === 'use');
  const isTest = (path: string): number => Number(classifyFile(path) === 'test');
  const callers = [...context.callers].sort(
    (left, right) => isTest(left.file) - isTest(right.file) || isUse(left) - isUse(right),
  );
  const limit = full ? Infinity : ROWS;
  const source = context.source.split('\n');
  const lines = full ? source : source.slice(0, SOURCE_LINES);
  const users = new Set(callers.map((edge) => edge.file)).size;
  const reached = [...new Set(indirect.map((one) => one.file))].sort((left, right) => isTest(left) - isTest(right));
  const others = [
    ...titled('Imported or re-exported only by', fewFiles(handedOnBy, full ? Infinity : NAMES)),
    ...possibleRows(possible, full),
    // Calls through those above are among the users already.
    ...relatedRows(hasMaybe(callers) ? related.filter(({ place }) => place === 'below') : related, full),
  ];
  return [
    [
      `${name}  ${displayPathRange(file, startLine, endLine)}`,
      ...lines.map((line, index) => `${displayLine(startLine + index)}  ${line}`),
      ...more(source.length - lines.length, 'line', ''),
    ],
    callers.length > 0
      ? [`Used by ${callers.length} in ${count(users, 'file')}`, ...callerRows(callers, limit)]
      : [others.length > 0 ? 'Nothing uses it for certain.' : 'Nothing in the project uses it.'],
    others,
    titled('Calls, first at line', calleeRows(callees, limit)),
    ...(hasMaybe([...callers, ...callees]) ? [[MAYBE]] : []),
    titled(
      `Used through those by ${count(indirect.length, 'more symbol')} in ${count(reached.length, 'file')} (scip-query affected ${name.replace(/\(\)$/, '')})`,
      fewFiles(reached, full ? Infinity : REACHED),
    ),
    historyRows(history),
  ];
}

function fileSections({ file, exports, internal, imports, importedBy, history }: FileContext, full: boolean) {
  const limit = full ? Infinity : ROWS;
  const files = full ? Infinity : NAMES;
  return [
    exports.length > 0
      ? [
          `${file}: what other files use of it, with the number of files`,
          ...exports.slice(0, limit).map((one) => `  ${exportRow(one)}`),
          ...more(exports.length - limit, 'definition'),
        ]
      : [`${file}: no other file uses what it declares.`],
    titled('Used only inside', internal.length > 0 ? [`  ${fewNames(internal, full ? Infinity : NAMES)}`] : []),
    titled('Imports', fewFiles(imports, files)),
    titled('Imported by', fewFiles(importedBy, files)),
    historyRows(history),
  ];
}

function moduleSections({ files, exports, imports, importedBy }: ModuleContext, full: boolean): string[][] {
  const limit = full ? Infinity : ROWS;
  const few = full ? Infinity : NAMES;
  return [
    [count(files.length, 'file'), ...fewFiles(files, few)],
    exports.length > 0
      ? [
          'What code outside uses, with the number of files',
          ...fewRows(exports, limit, 'definition', ({ file }) => file, exportRow),
        ]
      : ['No code outside uses what it declares.'],
    titled('Depends on', fewFiles(imports, few)),
    titled('Used by', fewFiles(importedBy, few)),
  ];
}

/** Characters of a signature. */
const SIGNATURE = 100;

/** `45 function parse(text: string): Node (5)`, the name with that of its class or type in front. */
function exportRow({ name, startLine, usedBy, ...definition }: ContextExport): string {
  const signature = definition.signature?.replace(/([([{<]) /g, '$1').replace(/,? ([)\]>])/g, '$1');
  const leaf = name.slice(name.lastIndexOf('.') + 1).replace(/\(\)$/, '');
  const at = signature ? new RegExp(`(?<![\\w$])${escapeRegExp(leaf)}(?![\\w$])`).exec(signature)?.index : undefined;
  const whole =
    signature && at !== undefined
      ? signature.slice(0, at).replace('(enum member) ', '') +
        name.replace(/\(\)$/, '') +
        signature.slice(at + leaf.length)
      : `${name}${signature ? `  ${signature}` : ''}`;
  const short = whole.length > SIGNATURE ? `${whole.slice(0, SIGNATURE - 1)}…` : whole;
  return `${displayLine(startLine)} ${short} (${usedBy.length})`;
}

function historyRows(history: SymbolContext['history']): string[] {
  if (!history) return [];
  const last = new Date(history.lastChangedAt * 1000).toISOString().slice(0, 10);
  const partners = history.partners.map(({ file, together }) => `${file} (${together} times)`);
  return [
    `History of the file: ${count(history.changes, 'recent commit')}, ${count(history.fixChanges, 'fix', 'fixes')}, last on ${last}` +
      (partners.length > 0 ? `, often together with ${partners.join(', ')}` : ''),
  ];
}
