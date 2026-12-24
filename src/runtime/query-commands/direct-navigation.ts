import { count } from '../../domain/wording.js';
import {
  codeBatch,
  type CodeBatchEntry,
  type CodeBatchResult,
  type CodeFileMemberMode,
  type CodeResolutionCandidate,
  type CodeResult,
} from '../../queries/navigation/code.js';
import { resolveFile } from '../../symbols/target.js';
import { outline, type OutlineNode } from '../../queries/navigation/outline.js';
import { possibleRefs, refs, type RefResult } from '../../queries/navigation/refs.js';
import type { ScipDatabase } from '../../storage/db.js';
import { nothingFits } from '../../symbols/symbol-lookup.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import {
  option,
  parseNonNegativeInteger,
  parsePositiveInteger,
  withJsonOptions,
} from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  reportCommand,
  stringArg,
  stringArrayArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayLine, displayPathRange, displayRange, render } from '../command-kit/render.js';
import {
  failIfUnknown,
  symbolResolutionBefore,
  symbolResolutionEmptyMessage,
  withSymbolResolutionJson,
} from './symbol-resolution.js';

const handleOutline = reportCommand<OutlineNode[]>({
  commandName: 'outline',
  query: ({ db, args }) => outline(db, stringArg(args, 0)),
  emptyMessage: (roots, { db, args }) =>
    roots.length === 0 ? `${resolveFile(db, stringArg(args, 0))} declares nothing the index knows of.` : undefined,
  toJson: linesFromOne,
  render: (roots, { db, args, opts }) => {
    console.log(resolveFile(db, stringArg(args, 0)));
    // The file itself is the first line already.
    const topLevel = roots.flatMap((root) => (root.symbol.endsWith('/') ? root.children : [root]));
    printOutline(topLevel, booleanOptionValue(opts, 'signatures'), 0, '');
  },
});

function printOutline(nodes: readonly OutlineNode[], showSignatures: boolean, indent: number, owner: string): void {
  for (const { shortName, startLine, endLine, signature, children } of nodes) {
    const name = shortName.startsWith(`${owner}.`) ? shortName.slice(owner.length + 1) : shortName;
    const shown = showSignatures && signature ? `  - ${trimSignature(signature)}` : '';
    console.log(`${'  '.repeat(indent)}${displayRange(startLine, endLine)}  ${name}${shown}`);
    printOutline(children, showSignatures, indent + 1, shortName);
  }
}

function trimSignature(signature: string): string {
  const maxLength = 120;
  return signature.length > maxLength ? `${signature.slice(0, maxLength - 3)}...` : signature;
}

interface References {
  all: RefResult[];
  rows: RefResult[];
  possible: ReturnType<typeof possibleRefs>;
}

const handleRefs = reportCommand<References>({
  commandName: 'refs',
  query: ({ db, args, opts }) => {
    const all = refs(db, stringArg(args, 0));
    return {
      all,
      rows: all.slice(0, numberOptionValue(opts, 'limit')),
      possible: possibleRefs(db, stringArg(args, 0)),
    };
  },
  emptyMessage: ({ all, possible }, { db, args }) =>
    all.length + possible.length === 0
      ? symbolResolutionEmptyMessage(db, stringArg(args, 0), 'No references found.')
      : undefined,
  toJson: ({ all, rows, possible }, { db, args }) => ({
    ...withSymbolResolutionJson(db, stringArg(args, 0), rows, 'references'),
    omitted: all.length - rows.length,
    possible: linesFromOne(possible),
  }),
  render: ({ all, rows, possible }, { db, args }) => {
    symbolResolutionBefore(db, stringArg(args, 0));
    if (all.length === 0) console.log('Nothing uses it for certain.');
    render.groupedByFile(rows, referenceText);
    const omitted = all.length - rows.length;
    if (omitted > 0)
      console.log(`\n${count(omitted, 'more reference')} not shown; run again without --limit to see them.`);
    printPossible(possible);
  },
  after: ({ all }, { db, args }) => {
    if (all.length === 0) failIfUnknown(db, stringArg(args, 0));
  },
});

/** More than this many lines with the same name say little about one method. */
const MOST_POSSIBLE = 20;

function printPossible(possible: References['possible']): void {
  if (possible.length === 0) return;
  const lines = count(possible.length, 'more line');
  const what = `${lines} ${possible.length === 1 ? 'uses' : 'use'} the name on a value whose type is not known`;
  if (possible.length > MOST_POSSIBLE) return console.log(`\n${what}.`);
  console.log(`\n${what}, so it may be this one:`);
  render.groupedByFile(possible, ({ line }) => `  line ${displayLine(line)}`);
}

const handleCode = reportCommand<CodeBatchResult>({
  commandName: 'code',
  query: ({ db, args, opts }) =>
    codeBatch(db, stringArrayArg(args, 0), {
      context: numberOptionValue(opts, 'context'),
      members: codeFileMemberMode(opts),
      localCalls: booleanOptionValue(opts, 'localCalls'),
      literals: booleanOptionValue(opts, 'bindings'),
    }),
  toJson: linesFromOne,
  render: (result, { db }) => process.stdout.write(codeText(db, result)),
  after: ({ missing }) => {
    if (missing > 0) process.exitCode = 1;
  },
});

function codeFileMemberMode(opts: Readonly<Record<string, unknown>>): CodeFileMemberMode {
  const value = stringOptionValue(opts, 'members') ?? 'exported';
  if (value === 'exported' || value === 'all') return value;
  throw new RangeError(`--members must be "exported" or "all", got "${value}".`);
}

function codeText(db: ScipDatabase, { requested, entries, literalValues }: CodeBatchResult): string {
  const lines: string[] = [];
  const printed = new Set<string>();
  for (const entry of entries) {
    if (requested > 1 && entry.results.length > 0) lines.push(`${entry.selector}:`);
    for (const source of entry.results) {
      const place = displayPathRange(source.relativePath, source.startLine, source.endLine);
      lines.push(...(printed.has(place) ? [`${place} is above.`] : sourceRows(place, source)), '');
      printed.add(place);
    }
    lines.push(...entryNotes(db, entry));
  }
  if (literalValues.length > 0) lines.push('Constants used above:');
  for (const { name, relativePath, startLine, endLine, source } of literalValues)
    lines.push(`  ${name} @ ${displayPathRange(relativePath, startLine, endLine)}`, `    ${source}`);
  return `${lines.join('\n').trimEnd()}\n`;
}

const sourceRows = (place: string, { shortName, language, startLine, source }: CodeResult): string[] => [
  `${place}  ${shortName}  [${language ?? 'unknown'}]`,
  '',
  ...source.split('\n').map((text, index) => `  ${String(displayLine(startLine + index)).padStart(4)}  ${text}`),
];

/** What the reader has to know besides the source: what was left out, or why there is none. */
function entryNotes(
  db: ScipDatabase,
  { selector, status, results, candidates, omittedCandidates, ...entry }: CodeBatchEntry,
): string[] {
  if (status === 'missing') {
    return [
      entry.reason === 'definition-not-found'
        ? nothingFits(db, selector)
        : `Cannot read '${selector}': the project has no such file, or the file has fewer lines.`,
      '',
    ];
  }
  if (status === 'ambiguous') {
    const total = candidates.length + omittedCandidates;
    const all = results.length === total;
    return [
      `${total} definitions are called '${selector}'${all ? ', all shown above.' : '. Pick one by its lines:'}`,
      ...(all ? [] : candidates.map((one) => `  ${placeOf(one)}  ${one.shortName}`)),
      ...(omittedCandidates > 0 ? [`  … ${omittedCandidates} more`] : []),
      '',
    ];
  }
  const { fileCoverage } = entry;
  if (!fileCoverage || fileCoverage.omitted.length === 0) return [];
  const { returnedDefinitions, totalDefinitions, omitted } = fileCoverage;
  return [
    `${returnedDefinitions} of the ${totalDefinitions} definitions in ${selector} are above: what it exports and what that needs.`,
    'The others, which --members all shows as well:',
    ...omitted.map(({ depth, signature, ...one }) => {
      const shown = signature ? `  - ${trimSignature(signature)}` : '';
      return `  ${'  '.repeat(depth)}${displayRange(one.startLine, one.endLine)}  ${one.shortName}${shown}`;
    }),
    '',
  ];
}

const placeOf = ({ relativePath, startLine, endLine }: CodeResolutionCandidate): string =>
  displayPathRange(relativePath, startLine, endLine);

export const directNavigationCommandDescriptors: CommandDescriptor[] = [
  {
    id: 'outline',
    command: 'outline <file>',
    group: 'Find your way',
    description: 'What a file declares, nested as in the file, with line ranges',
    options: withJsonOptions([option('--signatures', 'Also the start of each signature')]),
    examples: ['scip-query outline src/service.ts'],
    handler: handleOutline,
  },
  {
    id: 'refs',
    command: 'refs <symbol>',
    group: 'Find your way',
    description: 'Every place that uses a symbol, and how',
    options: withJsonOptions([option('-n, --limit <n>', 'Places to report (default all)', parsePositiveInteger)]),
    examples: ['scip-query refs parseConfig', 'scip-query refs src/config.ts:42', 'scip-query refs react/useEffect'],
    handler: handleRefs,
  },
  {
    id: 'code',
    command: 'code <selectors...>',
    group: 'Find your way',
    description: 'The source of symbols, line ranges, or what files export',
    options: withJsonOptions([
      option('-C, --context <n>', 'Lines to add above and below (default 0)', parseNonNegativeInteger),
      option('--bindings', 'Also constants the source uses and does not show'),
      option('--local-calls', 'For a line range, also the functions of the same file that it calls'),
      option(
        '--members <exported|all>',
        'For a file, what it exports and needs for that, or all of it (default exported)',
      ),
    ]),
    examples: ['scip-query code parseRequest handleRequest', 'scip-query code src/api.ts src/web.ts:10-40'],
    handler: handleCode,
  },
];

function referenceText(reference: RefResult): string {
  const use = reference.evidence === 'indexed-definition' ? 'definition' : (reference.use ?? 'reference');
  const place = reference.enclosing ? ` in ${reference.enclosing}` : '';
  return `  line ${displayLine(reference.line)}  ${use}${place}`;
}
