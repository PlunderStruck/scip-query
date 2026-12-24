import { groupBy } from '../../domain/group-by.js';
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
import { classifyFile } from '../../domain/file-kind.js';
import type { ScipDatabase } from '../../storage/db.js';
import { nothingFits } from '../../symbols/symbol-lookup.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parseNonNegativeInteger } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  queryCommand,
  rowLimit,
  stringArg,
  stringArrayArg,
  stringOptionValue,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { FILES, fewFiles, fewRows, fileTree, more, type FileEntry } from './file-tree.js';
import { displayLine, displayPathRange, displayRange } from '../command-kit/render.js';
import { failIfUnknown, nothingAbout, symbolNotice, withSymbolResolutionJson } from './symbol-resolution.js';

/** Declarations of a file printed before `--full`. */
const DECLARATIONS = 200;

const outlineCommandDescriptor = queryCommand<OutlineNode[]>(
  {
    id: 'outline',
    command: 'outline <file>',
    group: 'Find your way',
    description: 'What a file declares, nested as in the file, with line ranges',
    options: [
      option('--signatures', 'Also the start of each signature'),
      option('--full', `Print every declaration, also in files with more than ${DECLARATIONS}`),
    ],
    examples: ['scip-query outline src/service.ts'],
  },
  {
    query: ({ db, args }) => outline(db, stringArg(args, 0)),
    toJson: linesFromOne,
    text: (roots, { db, args, opts }) => {
      const file = resolveFile(db, stringArg(args, 0));
      if (roots.length === 0) return [`${file} declares nothing the index knows of.`];
      // The file itself is the first line already.
      const topLevel = roots.flatMap((root) => (root.symbol.endsWith('/') ? root.children : [root]));
      return [file, ...outlineRows(topLevel, booleanOptionValue(opts, 'signatures'), rowLimit(opts, DECLARATIONS))];
    },
  },
);

const sizeOf = (nodes: readonly OutlineNode[]): number =>
  nodes.reduce((sum, { children }) => sum + 1 + sizeOf(children), 0);

/** The declarations of a file. When they are too many, only the outer ones, with the number inside each. */
function outlineRows(nodes: readonly OutlineNode[], signatures: boolean, limit: number, owner = ''): string[] {
  const all = sizeOf(nodes);
  if (all <= limit) return nestedRows(nodes, signatures, '  ', owner);
  const rows = nodes.slice(0, limit).map((node) => {
    const inside = sizeOf(node.children);
    return `  ${outlineRow(node, signatures, owner)}${inside > 0 ? `  (${inside} inside)` : ''}`;
  });
  return [...rows, ...more(all - rows.length, 'declaration')];
}

const nestedRows = (nodes: readonly OutlineNode[], signatures: boolean, indent: string, owner: string): string[] =>
  nodes.flatMap((node) => [
    `${indent}${outlineRow(node, signatures, owner)}`,
    ...nestedRows(node.children, signatures, `${indent}  `, node.shortName),
  ]);

function outlineRow({ shortName, startLine, endLine, signature }: OutlineNode, signatures: boolean, owner: string) {
  const name = shortName.startsWith(`${owner}.`) ? shortName.slice(owner.length + 1) : shortName;
  return `${displayRange(startLine, endLine)}  ${name}${signatures && signature ? `  ${trimSignature(signature)}` : ''}`;
}

function trimSignature(signature: string): string {
  const maxLength = 120;
  return signature.length > maxLength ? `${signature.slice(0, maxLength - 1)}…` : signature;
}

interface References {
  all: RefResult[];
  possible: ReturnType<typeof possibleRefs>;
}

/** Uses printed before `--full`. */
const USES = 200;

const refsCommandDescriptor = queryCommand<References>(
  {
    id: 'refs',
    command: 'refs <symbol>',
    group: 'Find your way',
    description: 'Every line that uses a symbol, and how',
    options: [option('--full', `Print every line, not the first ${USES}`)],
    examples: ['scip-query refs parseConfig', 'scip-query refs src/config.ts:42', 'scip-query refs react/useEffect'],
  },
  {
    query: ({ db, args }) => ({ all: refs(db, stringArg(args, 0)), possible: possibleRefs(db, stringArg(args, 0)) }),
    toJson: ({ all, possible }, { db, args }) => ({
      ...withSymbolResolutionJson(db, stringArg(args, 0), all, 'references'),
      possible: linesFromOne(possible),
    }),
    text: ({ all, possible }, { db, args, opts }) => {
      const asked = stringArg(args, 0);
      if (all.length + possible.length === 0) return [nothingAbout(db, asked, 'No references found.')];
      const limit = rowLimit(opts, USES);
      const ordered = [...all].sort((left, right) => Number(isTest(left)) - Number(isTest(right)));
      const shown = ordered.slice(0, limit);
      const files = groupBy(shown, ({ relativePath }) => relativePath);
      const others = [...new Set(ordered.map(({ relativePath }) => relativePath))].filter((file) => !files.has(file));
      return [
        ...symbolNotice(db, asked),
        all.length === 0
          ? 'Nothing uses it for certain.'
          : `${count(all.length, 'line')} in ${count(files.size + others.length, 'file')}`,
        ...fileTree([...files].map(([file, uses]) => useEntry(file, uses))),
        ...more(all.length - shown.length, 'line'),
        ...(others.length > 0 ? ['Other files that use it:', ...fewFiles(others)] : []),
        ...possibleRows(possible, limit === Infinity),
      ];
    },
    after: ({ all }, { db, args }) => {
      if (all.length === 0) failIfUnknown(db, stringArg(args, 0));
    },
  },
);

const isTest = ({ relativePath }: RefResult): boolean => classifyFile(relativePath) === 'test';

/** The uses in one file: those at module level beside its name, the others below, one row per declaration around them. */
function useEntry(file: string, uses: readonly RefResult[]): FileEntry {
  const places = groupBy(uses, ({ enclosing = '' }) => enclosing);
  const text = places.has('') ? linesByUse(places.get('')!) : undefined;
  const rows = [...places].flatMap(([place, own]) => (place ? [`${place}: ${linesByUse(own)}`] : []));
  const whole = [...(text ? [text] : []), ...rows].join('; ');
  return whole.length <= BRIEF ? { file, text: whole } : { file, text, rows };
}

/** Characters that fit beside the name of a file. */
const BRIEF = 60;

/** `call 12, 40; import 3` */
const linesByUse = (uses: readonly RefResult[]): string =>
  [...groupBy(uses, ({ evidence, use }) => (evidence === 'indexed-definition' ? 'definition' : (use ?? 'reference')))]
    .map(([use, own]) => `${use} ${own.map(({ line }) => displayLine(line)).join(', ')}`)
    .join('; ');

/** More than this many lines with the same name say little about one method. */
const MOST_POSSIBLE = 20;

function possibleRows(possible: References['possible'], full: boolean): string[] {
  if (possible.length === 0) return [];
  const what = `${count(possible.length, 'more line')} ${possible.length === 1 ? 'uses' : 'use'} the name on a value whose type is not known`;
  if (possible.length > MOST_POSSIBLE && !full) return [`${what} (--full)`];
  const files = groupBy(possible, ({ relativePath }) => relativePath);
  return [
    `${what}, so it may be this one:`,
    ...fileTree(
      [...files].map(([file, lines]) => ({ file, text: lines.map(({ line }) => displayLine(line)).join(', ') })),
    ),
  ];
}

/** Lines of source printed before `--full`. */
const LINES = 400;

const codeCommandDescriptor = queryCommand<CodeBatchResult>(
  {
    id: 'code',
    command: 'code <selectors...>',
    group: 'Find your way',
    description: 'The source of symbols, line ranges, or what files export',
    options: [
      option('-C, --context <n>', 'Lines to add above and below (default 0)', parseNonNegativeInteger),
      option('--bindings', 'Also constants the source uses and does not show'),
      option('--local-calls', 'For a line range, also the functions of the same file that it calls'),
      option(
        '--members <exported|all>',
        'For a file, what it exports and needs for that, or all of it (default exported)',
      ),
      option('--full', `Print symbols and files whole, also beyond ${LINES} lines`),
    ],
    examples: ['scip-query code parseRequest handleRequest', 'scip-query code src/api.ts src/web.ts:10-40'],
  },
  {
    query: ({ db, args, opts }) =>
      codeBatch(db, stringArrayArg(args, 0), {
        context: numberOptionValue(opts, 'context'),
        members: codeFileMemberMode(opts),
        localCalls: booleanOptionValue(opts, 'localCalls'),
        literals: booleanOptionValue(opts, 'bindings'),
      }),
    toJson: linesFromOne,
    text: (result, { db, opts }) => codeRows(db, result, rowLimit(opts, LINES)),
    after: ({ missing }) => {
      if (missing > 0) process.exitCode = 1;
    },
  },
);

function codeFileMemberMode(opts: Readonly<Record<string, unknown>>): CodeFileMemberMode {
  const value = stringOptionValue(opts, 'members') ?? 'exported';
  if (value === 'exported' || value === 'all') return value;
  throw new RangeError(`--members must be "exported" or "all", got "${value}".`);
}

function codeRows(db: ScipDatabase, { requested, entries, literalValues }: CodeBatchResult, limit: number): string[] {
  const page = new Page(db, limit);
  const rows = entries.flatMap((entry) => {
    const own = page.add(entry);
    const title = requested > 1 && own.length > 0 ? [`${entry.selector}:`] : [];
    return [...title, ...own, ...entryNotes(db, entry, limit === Infinity)];
  });
  rows.push(...page.unprinted());
  if (literalValues.length > 0) rows.push('Constants used above:');
  for (const { name, relativePath, startLine, endLine, source } of literalValues)
    rows.push(`  ${name}  ${displayPathRange(relativePath, startLine, endLine)}`, `    ${source}`);
  while (rows.at(-1) === '') rows.pop();
  return rows;
}

/** Fewer lines than this show too little of something long. */
const FEW_LINES = 20;

/** Source to print, with the room that is left for it. */
class Page {
  readonly #printed = new Set<string>();
  readonly #unprinted: CodeResult[] = [];
  #room: number;

  constructor(
    private readonly db: ScipDatabase,
    private readonly limit: number,
  ) {
    this.#room = limit;
  }

  add({ selector, results }: CodeBatchEntry): string[] {
    // Whoever names the lines wants them.
    if (/:\d+(?:-\d+)?$/.test(selector)) return results.flatMap((source) => [...this.#source(source, Infinity), '']);
    return results.flatMap((source) => {
      if (this.#room < FEW_LINES && source.endLine - source.startLine >= this.#room) {
        this.#unprinted.push(source);
        return [];
      }
      const lines = this.#source(source, this.#room);
      this.#room = Math.max(0, this.#room - lines.length);
      return [...lines, ''];
    });
  }

  #source(source: CodeResult, room: number): string[] {
    const place = displayPathRange(source.relativePath, source.startLine, source.endLine);
    if (this.#printed.has(place)) return [`${place} is above.`];
    this.#printed.add(place);
    return sourceRows(this.db, place, source, room);
  }

  /** Where to find what there was no room for. */
  unprinted(): string[] {
    const rows = fewRows(
      this.#unprinted,
      FILES,
      'definition',
      ({ relativePath }) => relativePath,
      ({ startLine, endLine, shortName }) => `${displayRange(startLine, endLine)} ${shortName}`,
    );
    return rows.length === 0 ? [] : [`Beyond ${this.limit} lines, so only where it is (--full):`, ...rows, ''];
  }
}

/** Source with its line numbers. When it is too long, what it declares, or else its first lines. */
function sourceRows(
  db: ScipDatabase,
  place: string,
  { symbol, shortName, relativePath, startLine, source }: CodeResult,
  room: number,
): string[] {
  const lines = source.split('\n');
  const numbered = (some: readonly string[]): string[] =>
    some.map((text, index) => `${displayLine(startLine + index)}  ${text}`);
  const title = `${place}  ${shortName}`;
  if (lines.length <= room) return [title, ...numbered(lines)];
  const length = `${title}  (${count(lines.length, 'line')}`;
  const inside = membersOf(outline(db, relativePath), symbol);
  if (inside.length > 0)
    return [
      `${length}, too long to print. What it declares; ask for one by its name or lines, or for all with --full)`,
      ...outlineRows(inside, false, DECLARATIONS, shortName),
    ];
  return [title, ...numbered(lines.slice(0, room)), ...more(lines.length - room, 'line')];
}

function membersOf(nodes: readonly OutlineNode[], symbol: string): readonly OutlineNode[] {
  for (const node of nodes) {
    const found = node.symbol === symbol ? node.children : membersOf(node.children, symbol);
    if (found.length > 0) return found;
  }
  return [];
}

/** What the reader has to know besides the source: what was left out, or why there is none. */
function entryNotes(
  db: ScipDatabase,
  { selector, status, results, candidates, omittedCandidates, ...entry }: CodeBatchEntry,
  full: boolean,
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
  const limit = full ? Infinity : FILES;
  return [
    `Above are ${returnedDefinitions} of the ${totalDefinitions} definitions in ${selector}: what it exports and what that needs. The others (--members all):`,
    ...omitted.slice(0, limit).map(({ depth, signature, ...one }) => {
      const shown = signature ? `  ${trimSignature(signature)}` : '';
      return `  ${'  '.repeat(depth)}${displayRange(one.startLine, one.endLine)}  ${one.shortName}${shown}`;
    }),
    ...more(omitted.length - limit, 'definition'),
    '',
  ];
}

const placeOf = ({ relativePath, startLine, endLine }: CodeResolutionCandidate): string =>
  displayPathRange(relativePath, startLine, endLine);

export const directNavigationCommandDescriptors: CommandDescriptor[] = [
  outlineCommandDescriptor,
  refsCommandDescriptor,
  codeCommandDescriptor,
];
