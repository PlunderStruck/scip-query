import { posix } from 'node:path';
import { groupBy } from '../../domain/group-by.js';
import { count } from '../../domain/wording.js';
import { dead } from '../../queries/index.js';
import type { DeadCode, UnusedDeclaration } from '../../queries/index.js';
import type { ScipDatabase } from '../../storage/db.js';
import { cleanupPatch, verifyCleanup, type CleanupVerification } from '../cleanup/verify.js';
import type { FileEdits } from '../cleanup/kept-loads.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option } from '../command-kit/command-spec-builders.js';
import { booleanOptionValue, queryCommand, stringArrayArg } from '../command-kit/command-execution.js';
import { fewEntries, fewNames, fewRows } from './file-tree.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayRange, sections, titled } from '../command-kit/render.js';

/** Rows printed before `--full` of the files and of the declarations that can go, and of each other kind. */
const [ROWS, OTHER_ROWS] = [30, 15];

/** Names of files that use another one, with `--full`, and places listed in a note. */
const FEW = 3;
const MOST_CALLS = 6;

interface DeadReport {
  found: DeadCode;
  removal?: { verification: CleanupVerification; edits: FileEdits; db: ScipDatabase };
}

const deadCommandDescriptor = queryCommand<DeadReport>(
  {
    id: 'dead',
    command: 'dead [paths...]',
    group: 'Clean up',
    description: 'Files and code nothing uses, with all that only they needed, and what only tests use',
    options: [
      option('--patch', 'Print a patch for git apply that takes it out, once the compiler finds nothing missing'),
      option('--exports', 'Also exports only their own file uses'),
      option('--published', 'Also what published packages offer and nothing here uses'),
      option('--full', 'Print every row, not only the largest of each kind, and what used each of them'),
    ],
    examples: ['scip-query dead', 'scip-query dead src/legacy --patch | git apply'],
  },
  {
    query: ({ db, args, opts }) => {
      const found = dead(db, { paths: stringArrayArg(args, 0), published: booleanOptionValue(opts, 'published') });
      if (!booleanOptionValue(opts, 'patch') || isAllUsed(found)) return { found };
      const removal = { ...verifyCleanup(db, found), db };
      if (!removal.verification.ok) process.exitCode = 1;
      return { found, removal };
    },
    toJson: ({ found: { needlessExports, published, openPackages, unknownLoads, ...rows }, removal }, { opts }) =>
      linesFromOne({
        ...rows,
        ...(booleanOptionValue(opts, 'exports') ? { needlessExports } : {}),
        openPackages,
        unknownLoads,
        totals: Object.fromEntries(
          Object.entries({ ...rows, needlessExports, published }).map(([part, all]) => [
            part,
            { count: all.length, loc: linesOf(all) },
          ]),
        ),
        verification: removal?.verification,
        patch: removal && cleanupPatch(removal.db, removal.edits),
      }),
    text: ({ found, removal }, { opts }) => {
      if (booleanOptionValue(opts, 'patch')) return printPatch(found, removal);
      const [full, exports, published] = ['full', 'exports', 'published'].map((name) => booleanOptionValue(opts, name));
      const view = { full: full!, exports: exports!, published: published! };
      const rows = listed(found, view);
      const isAllInUse = rows.length + found.published.length === 0;
      return sections(isAllInUse ? [EVERYTHING_USED] : rows, notes(found, view));
    },
  },
);

interface View {
  full: boolean;
  exports: boolean;
  published: boolean;
}

const listed = (found: DeadCode, { full, exports }: View): string[] => {
  const { testOnlyFiles, testOnlyDeclarations, needlessExports } = found;
  const limit = full ? Infinity : OTHER_ROWS;
  return sections(
    removableRows(found, full),
    mentionedRows(found.mentionedFiles, limit),
    full ? unreadRows(found.unread) : [],
    titled(
      `${count(testOnlyFiles.length, 'file')} only tests use, each with its lines, ${size(testOnlyFiles)} in all`,
      fileRows(testOnlyFiles, limit, ({ importedBy }) => (full ? importedBy : [])),
    ),
    titled(
      `${count(testOnlyDeclarations.length, 'declaration')} only tests use, ${size(testOnlyDeclarations)} in all`,
      declarationRows(testOnlyDeclarations, limit),
    ),
    titled(
      `${count(needlessExports.length, 'export')} only their own file uses`,
      declarationRows(exports ? needlessExports : [], full ? Infinity : ROWS),
    ),
  );
};

/** What the rows leave out, and what to do next. */
function notes(found: DeadCode, { full, exports, published }: View): string[] {
  const { unread, needlessExports } = found;
  const lines = doubts(found);
  if (published && !isAllUsed(found)) lines.push('Users of the published packages may need what these offer');
  if (found.published.length > 0)
    lines.push(
      `Nothing here uses ${count(found.published.length, 'export')} of published packages, ${size(found.published)} in all (--published)`,
    );
  if (unread.length > 0 && !full) lines.push(`${unreadOnes(unread)}: ${whatTheyRun(unread)} (--full)`);
  if (needlessExports.length > 0 && !exports)
    lines.push(`${count(needlessExports.length, 'export')} used only by their own file (--exports)`);
  if (!isAllUsed(found))
    lines.push(
      `Take out what nothing uses, checked by the compiler: scip-query dead${published ? ' --published' : ''} --patch | git apply`,
    );
  return lines;
}

const EVERYTHING_USED = 'Everything is in use.';

const isAllUsed = ({ files, declarations }: DeadCode): boolean => files.length + declarations.length === 0;

const linesOf = (rows: ReadonlyArray<{ loc: number }>): number => rows.reduce((sum, { loc }) => sum + loc, 0);

const size = (rows: ReadonlyArray<{ loc: number }>): string => count(linesOf(rows), 'line');

const summary = ({ files, declarations }: DeadCode): string =>
  `${[files.length && count(files.length, 'file'), declarations.length && count(declarations.length, 'declaration')]
    .filter(Boolean)
    .join(' and ')}, ${size([...files, ...declarations])} in all`;

function removableRows(found: DeadCode, full: boolean): string[] {
  if (isAllUsed(found)) return [];
  const { files, declarations } = found;
  const limit = full ? Infinity : ROWS;
  const users = ({ usedBy }: { usedBy: readonly string[] }): readonly string[] => (full ? usedBy : []);
  return [
    `Nothing uses ${summary(found)}${files.length > 0 ? '. Files with their lines:' : ':'}`,
    ...fileRows(files, limit, users),
    ...declarationRows(declarations, limit, users),
  ];
}

const mentionedRows = (files: DeadCode['mentionedFiles'], limit: number): string[] =>
  titled(
    `${count(files.length, 'file')} nothing imports, but something names`,
    fewEntries(limit === Infinity ? files.map(mentionedRow) : byFolder(files), limit),
  );

type Mentioned = DeadCode['mentionedFiles'][number];

const mentionedRow = ({ file, loc, mention }: Mentioned): { file: string; text: string } => ({
  file,
  text: `${loc}  see ${mention.file}:${mention.line + 1}`,
});

/** One row for files of a folder that the same place names. */
const byFolder = (files: readonly Mentioned[]): Array<{ file: string; text: string }> =>
  [
    ...groupBy(files, ({ file, mention }) => [posix.dirname(file), mention.file, mention.line].join('\n')).values(),
  ].flatMap((group) => {
    const [{ file, mention }] = group as [Mentioned];
    if (group.length < 3) return group.map(mentionedRow);
    const what = `${count(group.length, 'file')}, ${size(group)}`;
    return [{ file: `${posix.dirname(file)}/`, text: `${what}  see ${mention.file}:${mention.line + 1}` }];
  });

const unreadRows = (unread: DeadCode['unread']): string[] =>
  titled(
    `${unreadOnes(unread)}:`,
    fewRows(
      unread,
      Infinity,
      'declaration',
      ({ file }) => file,
      ({ startLine, endLine, name, runs }) => `${displayRange(startLine, endLine)} ${name}  ${runs}`,
    ),
  );

const unreadOnes = (unread: DeadCode['unread']): string =>
  `Nothing names ${count(unread.length, 'more declaration')}, but making them runs something`;

function whatTheyRun(unread: DeadCode['unread']): string {
  const times = new Map<string, number>();
  for (const { runs } of unread) times.set(runs, (times.get(runs) ?? 0) + 1);
  const most = [...times].sort(([, left], [, right]) => right - left);
  return fewNames(
    most.map(([runs, count]) => (count > 1 ? `${count} ${runs}` : runs)),
    MOST_CALLS,
  );
}

const usedBy = (names: readonly string[]): string => (names.length > 0 ? `  only used by ${fewNames(names, FEW)}` : '');

/** The largest files, each with its number of lines. */
const fileRows = <T extends { file: string; loc: number }>(
  files: readonly T[],
  limit: number,
  users: (row: T) => readonly string[],
): string[] =>
  fewEntries(
    files.map((row) => ({ file: row.file, text: `${row.loc}${usedBy(users(row))}` })),
    limit,
  );

const declarationRows = <T extends UnusedDeclaration>(
  declarations: readonly T[],
  limit: number,
  users: (row: T) => readonly string[] = () => [],
): string[] =>
  fewRows(
    declarations,
    limit,
    'declaration',
    ({ file }) => file,
    (row) => `${displayRange(row.startLine, row.endLine)} ${row.name}${usedBy(users(row))}`,
  );

/** Who else may use some of it. */
function doubts({ openPackages, unknownLoads }: DeadCode): string[] {
  const places = unknownLoads.map(({ file, line }) => `${file}:${line + 1}`);
  return [
    ...(openPackages.length > 0
      ? [
          `Other packages may load any file of ${fewNames(openPackages, FEW)} by path, for lack of "exports" in package.json`,
        ]
      : []),
    ...(places.length > 0
      ? [`Files loaded by a path that is not in the code may be among these: see ${fewNames(places, FEW)}`]
      : []),
  ];
}

/** The patch alone goes where `git apply` reads it. */
function printPatch(found: DeadCode, removal: DeadReport['removal']): void {
  if (!removal) return console.error(EVERYTHING_USED);
  const { verification, db, edits } = removal;
  const told = verification.ok
    ? [`Takes out ${summary(found)}. ${verdict(verification)}`, ...doubts(found)]
    : refusal(verification);
  for (const line of told) console.error(line);
  if (verification.ok) process.stdout.write(cleanupPatch(db, edits));
}

const refusal = ({ dangling, checkers, unchecked }: CleanupVerification): string[] => [
  'No patch, because something would be missing.',
  ...dangling.map(({ file, line, name }) => `  ${file}:${line + 1} still needs ${name}`),
  ...checkers.flatMap(({ checker, errors }) =>
    titled(
      `  ${checker} reports:`,
      errors.map((error) => `    ${error}`),
    ),
  ),
  ...(unchecked.length > 0 ? [`  No checker is installed for ${unchecked.join(', ')}`] : []),
];

function verdict({ editedFiles, checkedFiles, checkers }: CleanupVerification): string {
  const by = [...(checkedFiles > 0 ? ['the TypeScript compiler'] : []), ...checkers.map(({ checker }) => checker)];
  return `Checked with ${by.join(' and ')}: the ${count(editedFiles, 'changed file')} and the files that import them need nothing that goes.`;
}

export const cleanupCommandDescriptors: CommandDescriptor[] = [deadCommandDescriptor];
