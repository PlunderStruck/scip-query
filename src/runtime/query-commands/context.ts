import * as queries from '../../queries/index.js';
import type { ContextEdge, ContextExport, FileContext, ModuleContext, SymbolContext } from '../../queries/index.js';
import { nameInFile } from '../../domain/scip-symbol.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import {
  agentContract,
  doc,
  fixedClaimFamily,
  mixedClaimContract,
  option,
  parseInteger,
  withCompactJsonOptions,
} from '../command-kit/command-spec-builders.js';
import {
  definedLimitOption,
  definedNumberOption,
  sectionedReportCommand,
  stringArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { displayLine, displayPathRange, type ReportSection } from '../render.js';
import { symbolResolutionBefore, symbolResolutionEmptyMessage, withSymbolResolutionJson } from './symbol-resolution.js';

/** Source lines printed before the reader is pointed at the file; JSON output has all of them. */
const SOURCE_LINES = 120;

function symbolSections(context: SymbolContext, limit: number): ReportSection[] {
  const lines = context.source.split('\n');
  const cut = lines.length - SOURCE_LINES;
  const direct = new Set(context.callers.map(({ file }) => file));
  return [
    {
      title: `${context.name}  ${displayPathRange(context.file, context.startLine, context.endLine)}`,
      rows: [
        ...lines.slice(0, SOURCE_LINES).map((line, index) => `${displayLine(context.startLine + index)}  ${line}`),
        ...(cut > 0 ? [`… ${cut} more line(s) in ${context.file}`] : []),
      ],
    },
    {
      title: `USED BY  ${context.callers.length} place(s) in ${direct.size} file(s)`,
      rows: capped(context.callers, limit, (edge) => edgeRow(edge, edge.file)),
    },
    {
      title: 'CALLS',
      rows: capped(context.callees, limit, (edge) => edgeRow(edge, context.file)),
      skipIfEmpty: true,
    },
    {
      title: 'ALSO REACHED THROUGH THOSE USERS',
      rows: capped(
        context.indirect,
        limit,
        ({ file, symbol, depth }) =>
          `  ${file}  ${symbol === file ? '(module level)' : nameInFile(symbol)}  [${depth} steps]`,
      ),
      skipIfEmpty: true,
    },
    historySection(context.history),
  ];
}

/** Callers are listed where they make the call; callees where the target makes it. */
function edgeRow(edge: ContextEdge, site: string): string {
  const declared = edge.file === site ? '' : `  (${edge.file})`;
  const doubt = edge.relationship === 'source-call-candidate' ? '  [may run another implementation]' : '';
  return `  ${site}:${displayLine(edge.line)}  ${edge.name}${declared}  ${edge.code}${doubt}`;
}

function fileSections(context: FileContext, limit: number): ReportSection[] {
  return [
    {
      title: `${context.file}  definitions other files use`,
      rows: capped(context.exports, limit, exportRow, '  none'),
    },
    {
      title: 'USED ONLY INSIDE THIS FILE',
      rows: context.internal.length > 0 ? [`  ${context.internal.join(', ')}`] : [],
      skipIfEmpty: true,
    },
    { title: 'IMPORTS', rows: capped(context.imports, limit, (file) => `  ${file}`), skipIfEmpty: true },
    { title: 'IMPORTED BY', rows: capped(context.importedBy, limit, (file) => `  ${file}`), skipIfEmpty: true },
    historySection(context.history),
  ];
}

function moduleSections(context: ModuleContext, limit: number): ReportSection[] {
  return [
    { title: `${context.files.length} FILE(S)`, rows: capped(context.files, limit, (file) => `  ${file}`) },
    {
      title: 'DEFINITIONS CODE OUTSIDE USES',
      rows: capped(context.exports, limit, (row) => `  ${row.file}${exportRow(row)}`, '  none'),
    },
    { title: 'DEPENDS ON', rows: capped(context.imports, limit, (file) => `  ${file}`), skipIfEmpty: true },
    { title: 'USED BY', rows: capped(context.importedBy, limit, (file) => `  ${file}`), skipIfEmpty: true },
  ];
}

function exportRow({ name, startLine, usedBy, signature }: ContextExport): string {
  return `  ${displayLine(startLine)}  ${name}  used by ${usedBy.length} file(s)${signature ? `  ${signature}` : ''}`;
}

function historySection(history: SymbolContext['history']): ReportSection {
  if (!history) return { rows: [], skipIfEmpty: true };
  const last = new Date(history.lastChangedAt * 1000).toISOString().slice(0, 10);
  return {
    title: 'HISTORY OF THE FILE',
    rows: [
      `  ${history.changes} recent commit(s), ${history.fixChanges} of them fixes, last on ${last}`,
      ...history.partners.map(({ file, together }) => `  changed together ${together} time(s): ${file}`),
    ],
  };
}

function capped<Row>(rows: readonly Row[], limit: number, format: (row: Row) => string, empty = '  nothing'): string[] {
  if (rows.length === 0) return [empty];
  const omitted = rows.length - limit;
  return [...rows.slice(0, limit).map(format), ...(omitted > 0 ? [`  … ${omitted} more; use --full or --json`] : [])];
}

export const contextCommandDescriptor: CommandDescriptor = {
  id: 'context',
  command: 'context <target>',
  description: 'What to know before changing a symbol, file or folder: its source, who uses it and what it uses',
  options: withCompactJsonOptions([
    option('--impact-depth <n>', 'How many steps of indirect users to follow', parseInteger, 3),
    option('-s, --scope <path>', 'Keep only indirect users in files matching path'),
    option('-n, --limit <n>', 'Rows per section', parseInteger, 20),
    option('--full', 'Print every row'),
  ]),
  claims: mixedClaimContract(
    ['index-generation', 'live-workspace'],
    [
      fixedClaimFamily('compiler-graph', 'callers', 'compiler-graph'),
      fixedClaimFamily('change-history', 'history', 'change-history'),
    ],
  ),
  agent: agentContract(
    'What is this, who uses it, what does it use, and what else would a change reach?',
    ['source', 'users', 'callees', 'indirect users', 'imports', 'recent history'],
    [['symbol', 'file', 'module']],
    'bounded',
  ),
  renderShape: 'sectioned-report',
  docs: doc('Exploration', ['scip-query context parseSymbol', 'scip-query context src/service.ts']),
  handler: sectionedReportCommand<ReturnType<typeof queries.repositoryContext>>({
    commandName: 'context',
    query: ({ db, args, opts }) =>
      queries.repositoryContext(db, stringArg(args, 0), {
        impactDepth: definedNumberOption(opts, 'impactDepth', 3),
        scope: stringOptionValue(opts, 'scope'),
      }),
    emptyMessage: (result, { db, args }) => (result ? undefined : symbolResolutionEmptyMessage(db, stringArg(args, 0))),
    before: (result, { db, args }) => {
      if (result?.kind === 'symbol') symbolResolutionBefore(db, stringArg(args, 0));
    },
    sections: (result, { opts }) => {
      const limit = definedLimitOption(opts, 'limit', 20);
      if (!result) return [];
      if (result.kind === 'symbol') return symbolSections(result, limit);
      return result.kind === 'file' ? fileSections(result, limit) : moduleSections(result, limit);
    },
    toJson: (result, { db, args }) => withSymbolResolutionJson(db, stringArg(args, 0), result, 'context'),
  }),
};
