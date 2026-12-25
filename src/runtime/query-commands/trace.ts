import { count } from '../../domain/wording.js';
import { trace, traceBetween } from '../../queries/navigation/trace.js';
import type { Trace, TraceBetween, Traced, TraceNode } from '../../queries/navigation/trace.js';
import { possibleRefs } from '../../queries/navigation/refs.js';
import type { ScipDatabase } from '../../storage/db.js';
import { resolvePlace } from '../../symbols/place-lookup.js';
import { resolveSymbol } from '../../symbols/symbol-lookup.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parsePositiveInteger } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  optionalStringArg,
  queryCommand,
  rowLimit,
  stringArg,
} from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayLine, displayPathRange, sections, titled } from '../command-kit/render.js';
import { fewEntries, fewNames, linesPerFile, more } from './file-tree.js';
import { possibleRows } from './related-uses.js';
import { nothingAbout, placeNotice, withSymbolResolutionJson } from './symbol-resolution.js';

/** Rows each way before `--full`. */
const ROWS = 40;
/** And with it. Without an end, a trace would go through all of a large project. */
const FULL_ROWS = 2_000;
/** Packages, values and calls around a use named beside a function. */
const FEW = 5;
/** Components named for each function before `--full`. */
const COMPONENTS = 8;
/** Functions without calls of their own named below the one that calls them. */
const MOST = 12;

export const traceCommandDescriptor: CommandDescriptor = queryCommand<Trace | TraceBetween | null>(
  {
    id: 'trace',
    command: 'trace <target> [to]',
    group: 'Find your way',
    description:
      'What leads to some code and what it sets off, step by step across files, or the way from it to another',
    options: [
      option('--depth <n>', 'Steps to follow each way (default: as many as fit)', parsePositiveInteger),
      option(
        '--full',
        `Follow ${FULL_ROWS} calls each way instead of ${ROWS}, also into helpers the whole project uses`,
      ),
    ],
    examples: [
      'scip-query trace parseConfig',
      "scip-query trace 'POST /api/pay'",
      'scip-query trace src/routes/pay.ts chargeCard',
    ],
  },
  {
    query: ({ db, args, opts }) => {
      const [from, to] = [stringArg(args, 0), optionalStringArg(args, 1)];
      const isFull = booleanOptionValue(opts, 'full');
      const room = isFull ? FULL_ROWS : ROWS;
      if (to !== undefined && to !== from) return traceBetween(db, from, to, { room });
      return trace(db, from, { depth: numberOptionValue(opts, 'depth'), room, helpers: isFull });
    },
    toJson: (result, { db, args }) => {
      const asked = stringArg(args, 0);
      const isNamed = resolveSymbol(db, asked).match !== null && !(result && isTrace(result) && result.symbol === null);
      if (!result || isNamed) return withSymbolResolutionJson(db, asked, result, 'trace');
      return { matched: true, trace: linesFromOne(result) };
    },
    after: (result) => {
      if (!result) process.exitCode = 1;
    },
    text: (result, { db, args, opts }) => {
      const [from, to] = [stringArg(args, 0), optionalStringArg(args, 1)];
      if (!result) {
        const unknown = to !== undefined && resolvePlace(db, from) ? to : from;
        return [nothingAbout(db, unknown, 'Symbol not found.')];
      }
      const limit = rowLimit(opts, ROWS);
      return isTrace(result)
        ? oneTrace(db, from, result, limit)
        : waysBetween(result, [...placeNotice(db, from, result.from), ...placeNotice(db, to!, result.to)], limit);
    },
  },
);

const isTrace = (result: Trace | TraceBetween): result is Trace => 'callers' in result;

function oneTrace(db: ScipDatabase, asked: string, found: Trace, limit: number): string[] {
  const { callers, callees, components, tests, startLine, source, symbol } = found;
  const text = new TraceText(found, limit);
  const inTests = tests > 0 ? `${count(tests, 'use')} in tests` : '';
  const up = callers.length > 0 ? text.rows(callers) : [];
  const down = titled('What it sets off, in the order of the code', text.compactRows(callees));
  return sections(
    [
      ...placeNotice(db, asked, found),
      `${titleOf(found)}${extras(source ? { ...found, decorators: [] } : found)}`,
      ...(source?.split('\n').map((line, index) => `${displayLine(startLine + index)}  ${line}`) ?? []),
    ],
    callers.length > 0
      ? [`What leads to it${inTests ? `, besides ${inTests}` : ''}`, ...up]
      : components.length > 0
        ? []
        : [inTests ? `Nothing leads to it but ${inTests}.` : 'Nothing in the project leads to it.'],
    componentRows(components, limit),
    possibleRows(symbol ? possibleRefs(db, symbol) : [], limit === Infinity),
    down,
    [...text.notes],
  );
}

/** Components that use the code or what leads to it, each with the lines, for as many functions as there is room. */
function componentRows(components: Trace['components'], limit: number): string[] {
  const most = limit === Infinity ? Infinity : COMPONENTS;
  const rows: string[] = [];
  let omitted = 0;
  for (const { name, uses } of components) {
    const files = linesPerFile(uses.filter(({ isImport }) => !isImport));
    if (files.length === 0) continue;
    if (rows.length < limit) rows.push(`  ${name}`, ...fewEntries(files, most, '    '));
    else omitted += 1;
  }
  return titled('Used by components, found in their text', [...rows, ...more(omitted, 'function')]);
}

function waysBetween(
  { from, to, relation, start, ways, complete, isNear }: TraceBetween,
  notices: readonly string[],
  limit: number,
) {
  const farther = limit === Infinity ? '' : ' (--full looks farther)';
  if (relation === 'none') {
    const nothing = isNear
      ? `Nothing near ${from.name} and ${to.name} leads from one to the other or to both${farther}.`
      : `Neither ${from.name} nor ${to.name} leads to the other, and nothing leads to both.`;
    return [...notices, nothing];
  }
  const text = new TraceText(start!, limit, [from, to]);
  const [first, last] = relation === 'led' ? [to, from] : [from, to];
  const which = complete ? 'The ways' : `The shortest ways${limit === Infinity || isNear ? '' : ' (--full for more)'}`;
  const said = {
    leads: which,
    led: `${isNear ? `Nothing near ${from.name} leads to ${to.name}${farther}, but it does` : 'It is'} the other way around: ${first.name} leads to ${last.name}. ${which}`,
    common: `Neither leads to the other${isNear ? ` within a few steps${farther}` : ''}. Closest to both is ${start!.name}`,
  }[relation];
  return sections([...notices, said, titleOf(start!), ...text.rows(ways)], [...text.notes]);
}

const titleOf = ({ name, file, startLine, endLine }: Traced): string =>
  name === file ? file : `${name}  ${displayPathRange(file, startLine, endLine)}`;

/** `@Transactional  [stripe]  with db, payments` */
const extras = ({ decorators, packages, values }: Pick<TraceNode, 'decorators' | 'packages' | 'values'>): string =>
  (decorators.length > 0 ? `  ${fewNames(decorators.map(asDecorator), FEW)}` : '') +
  (packages.length > 0 ? `  [${fewNames(packages, FEW)}]` : '') +
  (values.length > 0 ? `  with ${fewNames(values, FEW)}` : '');

const asDecorator = (name: string): string => `@${name}`;

const WHY: Readonly<Record<NonNullable<TraceNode['why']>, { mark: string; note: (isFull: boolean) => string }>> = {
  elsewhere: { mark: ' ^', note: () => '^ stands elsewhere in the tree with its calls.' },
  shared: { mark: ' *', note: () => '* is used all over the project, so what comes next is left out (--full).' },
  path: { mark: '', note: () => '(by path): only its path stands there, so what is behind that is left out (--full).' },
  decorates: {
    mark: '',
    note: () => '(by decorator): that runs once with the class, so what calls the decorated code is left out (--full).',
  },
  room: { mark: ' +n', note: (isFull) => `+n steps more (${isFull ? '' : '--full, or '}trace that function).` },
};

const BY_TEXT = '(by text): a request, a message or a job goes there by its path or name, and no call says so.';
const OPEN = '? goes through an interface, a base class or a property, so something else may run.';

class TraceText {
  readonly notes = new Set<string>();
  /** Code whose place was printed already. */
  readonly #placed = new Set<string | null>();

  constructor(
    private readonly start: Traced,
    private readonly limit: number,
    /** Where ways end, over and over. */
    private readonly ends: readonly Traced[] = [],
  ) {}

  /** One row for each function. */
  rows(nodes: readonly TraceNode[], user: Pick<Traced, 'name' | 'file'> = this.start, indent = '  '): string[] {
    const ofFunction = user.name.endsWith(')');
    return [
      ...nodes
        .slice(0, this.limit)
        .flatMap((node) => [
          this.#row(node, user.file, indent, ofFunction),
          ...this.rows(node.next, node, `${indent}  `),
        ]),
      ...more(nodes.length - this.limit, 'function', indent),
    ];
  }

  /** The same, with those there is nothing to say about together in a last row. */
  compactRows(nodes: readonly TraceNode[], file = this.start.file, indent = '  '): string[] {
    const plain = nodes.filter(isPlain);
    const others = nodes.filter((node) => !isPlain(node));
    // Without its file `default()` could be anything.
    const names = plain.map((node) =>
      this.#name(/^default\b/.test(node.name) ? { ...node, name: `${node.file}/${node.name}` } : node),
    );
    return [
      ...others
        .slice(0, this.limit)
        .flatMap((node) => [this.#row(node, file, indent), ...this.compactRows(node.next, node.file, `${indent}  `)]),
      ...more(others.length - this.limit, 'function', indent),
      ...(plain.length > 0 ? [`${indent}${fewNames(names, this.limit === Infinity ? Infinity : MOST)}`] : []),
    ];
  }

  #row(node: TraceNode, file: string, indent: string, ofFunction = true): string {
    const place = node.name === node.file ? '' : `  ${node.file === file ? '' : node.file}:${displayLine(node.line)}`;
    const again = node.why === 'elsewhere' || this.ends.some(({ symbol }) => symbol === node.symbol);
    const known = again && this.#placed.has(node.symbol);
    this.#placed.add(node.symbol);
    const within = node.within.length > 0 ? `  in ${fewNames(node.within, FEW)}` : '';
    return `${indent}${this.#name(node, ofFunction)}${known ? '' : place}${within}${extras(node)}`;
  }

  #name({ symbol, name, relationship, through, omitted, why }: TraceNode, ofFunction = true): string {
    const shown = name.replace(/^(.*)\.<constructor>\(\)$/, 'new $1()');
    if (symbol !== null && symbol === this.start.symbol) return `${shown} (a circle, back at the start)`;
    const note = NOTE[relationship];
    if (note) this.notes.add(note);
    if (why) this.notes.add(WHY[why].note(this.limit === Infinity));
    const mark = why ? WHY[why].mark.replace('n', `${omitted}`) : '';
    // Of a value everybody knows that it is only named.
    const how = through ? ` ?${through}` : relationship === 'use' && !ofFunction ? '' : HOW[relationship];
    return `${shown}${how}${mark}`;
  }
}

const HOW: Readonly<Record<TraceNode['relationship'], string>> = {
  call: '',
  part: '',
  'possible-call': ' ?',
  base: ' ?',
  use: ' (passed on)',
  load: ' (by loading)',
  path: ' (by path)',
  text: ' (by text)',
  decorates: ' (by decorator)',
};

const NOTE: Readonly<Partial<Record<TraceNode['relationship'], string>>> = {
  'possible-call': OPEN,
  base: OPEN,
  text: BY_TEXT,
};

const isPlain = ({ next, omitted, decorators, packages, values }: TraceNode): boolean =>
  next.length + omitted + decorators.length + packages.length + values.length === 0;
