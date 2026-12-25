import { count } from '../../domain/wording.js';
import { classifyFile } from '../../domain/file-kind.js';
import * as queries from '../../queries/index.js';
import type { ConnectedFile, FileMap, MapLink, MapPart, MutualParts, PartsMap } from '../../queries/index.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option } from '../command-kit/command-spec-builders.js';
import { booleanOptionValue, optionalStringArg, queryCommand } from '../command-kit/command-execution.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { sections, titled } from '../command-kit/render.js';
import { declarationRows } from './declaration-rows.js';
import { fewEntries, fewFiles, fewNames, more } from './file-tree.js';

/** Printed before `--full`: parts, dependencies of each, names each is known for, pairs and files. */
const PARTS = 40;
const LINKS = 5;
const NAMES = 5;
const PAIRS = 8;
const FILES = 20;
const STARTS_SHOWN = 12;

export const mapCommandDescriptor: CommandDescriptor = queryCommand<PartsMap | FileMap>(
  {
    id: 'map',
    command: 'map [target]',
    group: 'Find your way',
    description: 'The parts of the project or a folder and how they connect, or what a file declares and who uses it',
    options: [option('--full', 'Print everything, not the largest parts and the first files')],
    examples: ['scip-query map', 'scip-query map src/queries', 'scip-query map src/service.ts'],
  },
  {
    query: ({ db, args }) => queries.map(db, optionalStringArg(args, 0)),
    toJson: linesFromOne,
    text: (found, { opts }) => {
      const full = booleanOptionValue(opts, 'full');
      return found.kind === 'file' ? fileText(found, full) : partsText(found, full);
    },
  },
);

function partsText(found: PartsMap, full: boolean): string[] {
  const { of, basis, files, leftOut, parts, offers, dependsOn, usedBy, starts } = found;
  const largest = new Set(
    [...parts].sort((left, right) => right.files - left.files).slice(0, full ? undefined : PARTS),
  );
  const shown = parts.filter((part) => largest.has(part));
  const alone = shown.filter((part) => part.dependsOn.length + part.usedBy.length === 0);
  const text = new PartRows(found, full);
  const others = Object.entries(leftOut).flatMap(([kind, size]) => (size > 0 ? [count(size, `${kind} file`)] : []));
  const mutual = queries.mutualParts(parts).filter((pair) => pair.parts.every((name) => text.isInside(name)));
  return sections(
    [
      `${of ?? 'The project'}: ${count(files, 'code file')} in ${count(parts.length, 'part')}, by ${basis === 'boundaries' ? 'declared boundaries' : 'folders'}` +
        (others.length > 0 ? `; ${others.join(', ')} left out` : ''),
      'Part, files (what others use most) → parts it depends on, by pairs of files; ← how many parts use it',
      ...shown.filter((part) => !alone.includes(part)).map((part) => text.row(part)),
      ...(alone.length > 0
        ? [`  Connected to nothing: ${alone.map(({ name, files: size }) => `${text.short(name)} ${size}`).join(', ')}`]
        : []),
      ...more(parts.length - shown.length, 'smaller part'),
    ],
    mutualRows(mutual, text, full ? Infinity : PAIRS),
    of === null
      ? []
      : [
          ...linkRow('It depends on', dependsOn, full),
          ...linkRow('Used from outside by', usedBy, full),
          ...(offers.length > 0
            ? [`What they use of it: ${offers.map((offer) => `${offer.name} ${offer.files}`).join(', ')}`]
            : []),
        ],
    startRows(starts, full),
  );
}

/** Files that import each other share a row, because there is nothing to say about how much they do. */
function mutualRows(pairs: readonly MutualParts[], text: PartRows, limit: number): string[] {
  const shown = pairs
    .slice(0, limit)
    .map(({ parts, files }) => ({ files, names: parts.map((name) => text.short(name)) }));
  const single = shown.filter(({ files: [there] }) => there === 1).map(({ names }) => names.join(' ⇄ '));
  return titled('Depend on each other, the weaker direction last', [
    ...shown
      .filter(({ files: [there] }) => there > 1)
      .map(({ names: [first, second], files: [there, back] }) => `  ${first} → ${second} ${there}, back ${back}`),
    ...(single.length > 0 ? [`  ${single.join(', ')}`] : []),
    ...more(pairs.length - limit, 'pair'),
  ]);
}

/** One row for each part, with names from the folder shown. */
class PartRows {
  readonly #inside: ReadonlySet<string>;

  constructor(
    private readonly map: PartsMap,
    private readonly full: boolean,
  ) {
    this.#inside = new Set(map.parts.map(({ name }) => name));
  }

  isInside = (name: string): boolean => this.#inside.has(name);

  short(name: string): string {
    const folder = `${this.map.of}/`;
    return name.startsWith(folder) ? name.slice(folder.length) : name;
  }

  row({ name, files, offers, dependsOn, usedBy }: MapPart): string {
    const known = offers.slice(0, NAMES).map((offer) => offer.name);
    const links = this.map.of === null || this.full ? dependsOn : dependsOn.filter((link) => this.isInside(link.name));
    const to = links.map((link) => this.short(link.name) + (files === 1 && link.files === 1 ? '' : ` ${link.files}`));
    return (
      `  ${this.short(name)}${files === 1 && /\.\w+$/.test(name) ? '' : ` ${files}`}` +
      (known.length > 0 ? ` (${known.join(', ')}${offers.length > NAMES ? ', …' : ''})` : '') +
      (links.length > 0 ? ` → ${fewNames(to, this.full ? Infinity : LINKS)}` : '') +
      (usedBy.length > 0 ? `; ← ${usedBy.length}` : '')
    );
  }
}

const linkRow = (title: string, links: readonly MapLink[], full: boolean): string[] =>
  links.length === 0
    ? []
    : [
        `${title}: ${fewNames(
          links.map(({ name, files }) => `${name} ${files}`),
          full ? Infinity : FILES,
        )}`,
      ];

const STARTS = {
  configured: 'entry roots of the configuration',
  framework: 'found by a framework',
  package: 'published by package.json',
  launch: 'named by scripts, pages or settings',
} as const;

function startRows(starts: PartsMap['starts'], full: boolean): string[] {
  return Object.entries(STARTS).flatMap(([reason, said]) => {
    const entries = starts
      .filter((start) => start.reason === reason)
      .map(({ file, behind }) => ({ file, text: behind > 0 ? `${behind}` : '' }));
    return titled(
      `Starts at, ${said}, with the files behind each`,
      fewEntries(entries, full ? Infinity : STARTS_SHOWN),
    );
  });
}

function fileText({ file, lines, declarations, imports, importedBy, history }: FileMap, full: boolean): string[] {
  const limit = full ? Infinity : FILES;
  const isTest = (path: string): boolean => classifyFile(path) === 'test';
  const usersBy = (relation: ConnectedFile['relation']): string[] =>
    importedBy.filter((one) => one.relation === relation).map((one) => one.file);
  const direct = usersBy('import');
  return sections(
    [
      `${file}, ${count(lines, 'line')}${history ? historyText(history) : ''}`,
      ...(declarations.length > 0
        ? [
            `Lines, what it declares (how many other files use it${throughBase(declarations) ? ', ?n through an interface or base class' : ''})`,
            ...declarationRows(declarations, full),
          ]
        : ['It declares nothing.']),
    ],
    titled(
      'Depends on',
      fewFiles(
        imports.map((one) => one.file),
        limit,
      ),
    ),
    titled(
      'Imported by',
      fewFiles(
        direct.filter((path) => !isTest(path)),
        limit,
      ),
    ),
    titled(
      'Imported by tests',
      fewFiles(
        direct.filter((path) => isTest(path)),
        limit,
      ),
    ),
    titled('Used by components, found in their text', fewFiles(usersBy('component'), limit)),
    titled('Named by its path in', fewFiles(usersBy('path'), limit)),
    titled(
      'Uses it without importing it, through a re-export or an inferred type',
      fewFiles(usersBy('symbol-use'), limit),
    ),
    ...(importedBy.length === 0 ? [['No other file uses it.']] : []),
  );
}

const throughBase = (nodes: FileMap['declarations']): boolean =>
  nodes.some((node) => node.usedThroughBase.length > 0 || throughBase(node.children));

function historyText({ changes, fixChanges, lastChangedAt, partners }: NonNullable<FileMap['history']>): string {
  const last = new Date(lastChangedAt * 1000).toISOString().slice(0, 10);
  const together = partners.map(({ file, together: times }) => `${file} (${times} times)`);
  return (
    `; ${count(changes, 'recent commit')}, ${count(fixChanges, 'fix', 'fixes')}, last on ${last}` +
    (together.length > 0 ? `, often together with ${together.join(', ')}` : '')
  );
}
