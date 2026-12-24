import { count } from '../../domain/wording.js';
import { cleanupPlan, dead } from '../../queries/index.js';
import type { CleanupPlan, UnusedDeclaration, UnusedFile, UnusedReport } from '../../queries/index.js';
import type { ScipDatabase } from '../../storage/db.js';
import { cleanupPatch, verifyCleanup, type CleanupVerification } from '../cleanup/verify.js';
import type { FileEdits } from '../cleanup/removal-edits.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { option, parsePositiveInteger } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  numberOptionValue,
  optionalStringArg,
  queryCommand,
} from '../command-kit/command-execution.js';
import { fewNames, fewRows, fileTree, more, type FileEntry } from './file-tree.js';
import { linesFromOne } from '../command-kit/json-output.js';
import { displayRange, sections, titled } from '../command-kit/render.js';

/** Rows printed per section before `--full`. */
const ROWS = 30;

/** Names of files that use another one, with `--full`. */
const USERS = 3;

const linesOf = (rows: ReadonlyArray<{ loc: number }>): number => rows.reduce((sum, { loc }) => sum + loc, 0);

/** The largest files, each with its number of lines. */
const fileRows = (files: readonly UnusedFile[], full: boolean, users: string): string[] => [
  ...fileTree(
    files.slice(0, full ? undefined : ROWS).map(
      ({ file, loc, importedBy }): FileEntry => ({
        file,
        text: `${loc}${full && importedBy.length > 0 ? `  ${users} ${fewNames(importedBy, USERS)}` : ''}`,
      }),
    ),
  ),
  ...more(full ? 0 : files.length - ROWS, 'file'),
];

const declarationRows = (declarations: readonly UnusedDeclaration[], full: boolean): string[] =>
  fewRows(
    declarations,
    full ? Infinity : ROWS,
    'declaration',
    ({ file }) => file,
    ({ startLine, endLine, name }) => `${displayRange(startLine, endLine)} ${name}`,
  );

const openRows = (packages: readonly string[]): string[] =>
  packages.length > 0
    ? [
        `Other packages may load any file of ${fewNames(packages, USERS)} by path, for lack of "exports" in package.json`,
      ]
    : [];

const deadCommandDescriptor = queryCommand<UnusedReport>(
  {
    id: 'dead',
    command: 'dead [scope]',
    group: 'Clean up',
    description: 'Files and code nothing uses, or only tests use',
    options: [
      option('--min-loc <n>', 'Leave out what is shorter than this many lines', parsePositiveInteger, 1),
      option('--exports', 'Also exports only their own file uses'),
      option('--full', `Print every row, not the ${ROWS} largest of each kind, and what imports the files`),
    ],
    examples: ['scip-query dead', 'scip-query dead src/lib --min-loc 10'],
  },
  {
    query: ({ db, args, opts }) =>
      dead(db, { scope: optionalStringArg(args, 0), minLoc: numberOptionValue(opts, 'minLoc') }),
    toJson: ({ needlessExports, openPackages, ...result }, { opts }) =>
      linesFromOne({
        ...result,
        openPackages,
        ...(booleanOptionValue(opts, 'exports') ? { needlessExports } : {}),
        totals: Object.fromEntries(
          Object.entries({ ...result, needlessExports }).map(([part, rows]) => [
            part,
            { count: rows.length, loc: linesOf(rows) },
          ]),
        ),
      }),
    text: ({ files, declarations, testOnlyFiles, testOnlyDeclarations, needlessExports, openPackages }, { opts }) => {
      const full = booleanOptionValue(opts, 'full');
      const exports = booleanOptionValue(opts, 'exports');
      const size = (rows: ReadonlyArray<{ loc: number }>): string => count(linesOf(rows), 'line');
      const found = sections(
        titled(
          `${count(files.length, 'file')} nothing loads or imports, each with its lines, ${size(files)} in all`,
          fileRows(files, full, 'imported by'),
        ),
        titled(
          `${count(declarations.length, 'declaration')} nothing uses, ${size(declarations)} in all`,
          declarationRows(declarations, full),
        ),
        titled(
          `${count(testOnlyFiles.length, 'file')} only tests use, each with its lines, ${size(testOnlyFiles)} in all`,
          fileRows(testOnlyFiles, full, 'imported by'),
        ),
        titled(
          `${count(testOnlyDeclarations.length, 'declaration')} only tests use, ${size(testOnlyDeclarations)} in all`,
          declarationRows(testOnlyDeclarations, full),
        ),
        exports
          ? titled(
              `${count(needlessExports.length, 'export')} only their own file uses`,
              declarationRows(needlessExports, full),
            )
          : [],
      );
      const notes = [
        ...openRows(openPackages),
        ...(needlessExports.length > 0 && !exports
          ? [`${count(needlessExports.length, 'export')} used only by their own file (--exports)`]
          : []),
        ...(files.length + declarations.length > 0
          ? ['What goes with it, and a patch that removes it all: scip-query cleanup-plan']
          : []),
      ];
      return sections(found.length > 0 ? found : ['Everything is in use.'], notes);
    },
  },
);

interface CleanupReport {
  plan: CleanupPlan;
  verified?: { verification: CleanupVerification; edits: FileEdits; db: ScipDatabase };
}

const NOTHING_TO_CLEAN_UP = 'Nothing to clean up: everything is in use.';

const cleanupPlanCommandDescriptor = queryCommand<CleanupReport>(
  {
    id: 'cleanup-plan',
    command: 'cleanup-plan [scope]',
    group: 'Clean up',
    description: 'What to delete: unused files and code, and everything only they needed',
    options: [
      option('--verify', 'Check that nothing left behind needs what goes, with the compiler and nothing written'),
      option('--patch', 'Check it, then print it as a patch for git apply'),
      option('--full', 'Print every row, and what used each of them'),
    ],
    examples: ['scip-query cleanup-plan src/legacy', 'scip-query cleanup-plan --patch | git apply'],
  },
  {
    query: ({ db, args, opts }) => {
      const plan = cleanupPlan(db, { scope: optionalStringArg(args, 0) });
      const wantsCheck = booleanOptionValue(opts, 'verify') || booleanOptionValue(opts, 'patch');
      if (!wantsCheck || isEmpty(plan)) return { plan };
      const verified = { ...verifyCleanup(db, plan), db };
      if (!verified.verification.ok) process.exitCode = 1;
      return { plan, verified };
    },
    toJson: ({ plan, verified }, { opts }) =>
      linesFromOne({
        ...plan,
        verification: verified?.verification,
        patch: verified && booleanOptionValue(opts, 'patch') ? cleanupPatch(verified.db, verified.edits) : undefined,
      }),
    text: ({ plan, verified }, { opts }) => {
      if (booleanOptionValue(opts, 'patch')) return printPatch(plan, verified);
      if (isEmpty(plan)) return [NOTHING_TO_CLEAN_UP];
      return sections(
        planRows(plan, booleanOptionValue(opts, 'full')),
        openRows(plan.openPackages),
        verified
          ? verificationRows(verified.verification)
          : ['Check it and get it as a patch: scip-query cleanup-plan --patch | git apply'],
      );
    },
  },
);

/** The patch alone goes where `git apply` reads it. */
function printPatch(plan: CleanupPlan, verified: CleanupReport['verified']): void {
  if (!verified) return console.error(NOTHING_TO_CLEAN_UP);
  if (!verified.verification.ok) return console.error(verificationRows(verified.verification).join('\n'));
  console.error([`${summary(plan)} ${verdict(verified.verification)}`, ...openRows(plan.openPackages)].join('\n'));
  process.stdout.write(cleanupPatch(verified.db, verified.edits));
}

const isEmpty = ({ files, declarations }: CleanupPlan): boolean => files.length + declarations.length === 0;

const summary = ({ files, declarations, loc }: CleanupPlan): string =>
  `${[files.length && count(files.length, 'file'), declarations.length && count(declarations.length, 'declaration')]
    .filter(Boolean)
    .join(' and ')} can go, ${count(loc, 'line')} in all.`;

function planRows(plan: CleanupPlan, full: boolean): string[] {
  const limit = full ? Infinity : ROWS;
  const only = (usedBy: readonly string[]): string =>
    full && usedBy.length > 0 ? `  only used by ${fewNames(usedBy, USERS)}` : '';
  return [
    summary(plan),
    ...titled('Files, with their lines', [
      ...fileTree(plan.files.slice(0, limit).map(({ file, loc, usedBy }) => ({ file, text: `${loc}${only(usedBy)}` }))),
      ...more(plan.files.length - limit, 'file'),
    ]),
    ...titled(
      'Declarations',
      fewRows(
        plan.declarations,
        limit,
        'declaration',
        ({ file }) => file,
        ({ startLine, endLine, name, usedBy }) => `${displayRange(startLine, endLine)} ${name}${only(usedBy)}`,
      ),
    ),
  ];
}

function verificationRows(verification: CleanupVerification): string[] {
  const { ok, dangling, checkers, unchecked } = verification;
  if (ok) return [verdict(verification)];
  return [
    'Do not apply this as it is.',
    ...dangling.map(({ file, line, name }) => `  ${file}:${line + 1} still needs ${name}`),
    ...checkers.flatMap(({ checker, errors }) =>
      titled(
        `  ${checker} reports:`,
        errors.map((error) => `    ${error}`),
      ),
    ),
    ...(unchecked.length > 0 ? [`  No checker is installed for ${unchecked.join(', ')}`] : []),
  ];
}

function verdict({ editedFiles, checkedFiles, checkers }: CleanupVerification): string {
  const by = [...(checkedFiles > 0 ? ['the TypeScript compiler'] : []), ...checkers.map(({ checker }) => checker)];
  return `Checked with ${by.join(' and ')}: the ${count(editedFiles, 'changed file')} and the files that import them need nothing that goes.`;
}

export const cleanupCommandDescriptors: CommandDescriptor[] = [deadCommandDescriptor, cleanupPlanCommandDescriptor];
