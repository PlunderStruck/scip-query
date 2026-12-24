import { count } from '../../queries/health/findings.js';
import { cleanupPlan, dead } from '../../queries/index.js';
import type { CleanupPlan, UnusedCode, UnusedDeclaration, UnusedFile } from '../../queries/index.js';
import type { ScipDatabase } from '../../storage/db.js';
import { cleanupPatch, verifyCleanup, type CleanupVerification } from '../cleanup/verify.js';
import type { FileEdits } from '../cleanup/removal-edits.js';
import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';
import { agentContract, doc, option, parseInteger, withJsonOption } from '../command-kit/command-spec-builders.js';
import {
  booleanOptionValue,
  definedNumberOption,
  optionalStringArg,
  reportCommand,
} from '../command-kit/command-execution.js';
import { commandOperation } from '../command-operation.js';
import { displayPathRange, displayRange, render } from '../render.js';

/** Rows printed per section before `--full`. */
const FEW = 20;

const lineCount = (rows: ReadonlyArray<{ loc: number }>): string =>
  count(
    rows.reduce((sum, { loc }) => sum + loc, 0),
    'line',
  );

const handleDead = reportCommand<UnusedCode>({
  commandName: 'dead',
  query: ({ db, args, opts }) =>
    dead(db, { scope: optionalStringArg(args, 0), minLoc: definedNumberOption(opts, 'minLoc', 1) }),
  emptyMessage: (result, { opts }) =>
    Object.entries(result).every(
      ([part, rows]) => rows.length === 0 || (part === 'needlessExports' && !booleanOptionValue(opts, 'exports')),
    )
      ? `Everything is in use.${needlessExportsNote(result)}`
      : undefined,
  toJson: ({ needlessExports, ...result }, { opts }) => ({
    ...result,
    ...(booleanOptionValue(opts, 'exports') ? { needlessExports } : {}),
    totals: Object.fromEntries(
      Object.entries({ ...result, needlessExports }).map(([part, rows]) => [
        part,
        { count: rows.length, loc: rows.reduce((sum, { loc }) => sum + loc, 0) },
      ]),
    ),
  }),
  render: (result, { opts }) => {
    const limit = booleanOptionValue(opts, 'full') ? Infinity : FEW;
    printFiles('Unused files: nothing loads them, and nothing in use imports them.', result.files, limit);
    printDeclarations('Unused code: no code in use needs it.', result.declarations, limit);
    printFiles('Files only tests use:', result.testOnlyFiles, limit);
    printDeclarations('Code only tests use:', result.testOnlyDeclarations, limit);
    if (booleanOptionValue(opts, 'exports'))
      printDeclarations(
        'Exports only their own file uses, so they need not be exported:',
        result.needlessExports,
        limit,
      );
    else if (result.needlessExports.length > 0) console.log(needlessExportsNote(result).trim());
    if (result.files.length + result.declarations.length > 0)
      console.log('What would go with it, and a patch that removes it all: scip-query cleanup-plan');
  },
});

const needlessExportsNote = ({ needlessExports }: UnusedCode): string =>
  needlessExports.length === 0
    ? ''
    : ` ${count(needlessExports.length, 'export')} used only by their own file. To list them, add --exports.`;

function printSection<T extends { loc: number }>(
  title: string,
  rows: readonly T[],
  limit: number,
  format: (row: T) => string,
): void {
  if (rows.length === 0) return;
  const more = rows.length > limit ? `, the ${limit} largest shown` : '';
  console.log(title);
  render.list(rows.slice(0, limit), (row) => `  ${format(row)}`);
  console.log(`  ${rows.length} in all, ${lineCount(rows)}${more}\n`);
}

const printFiles = (title: string, files: readonly UnusedFile[], limit: number): void =>
  printSection(
    title,
    files,
    limit,
    ({ file, loc, importedBy }) => `${file}  (${count(loc, 'line')}${among('imported by', importedBy)})`,
  );

const printDeclarations = (title: string, declarations: readonly UnusedDeclaration[], limit: number): void =>
  printSection(
    title,
    declarations,
    limit,
    ({ file, startLine, endLine, name, loc }) =>
      `${displayPathRange(file, startLine, endLine)}  ${name}  (${count(loc, 'line')})`,
  );

/** `, imported by a.ts, b.ts and 3 more` */
function among(verb: string, names: readonly string[]): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, 3);
  return `, ${verb} ${shown.join(', ')}${names.length > shown.length ? ` and ${names.length - shown.length} more` : ''}`;
}

interface CleanupReport {
  plan: CleanupPlan;
  verified?: { verification: CleanupVerification; edits: FileEdits; db: ScipDatabase };
}

const NOTHING_TO_CLEAN_UP = 'Nothing to clean up: everything is in use.';

const handleCleanupPlan = reportCommand<CleanupReport>({
  commandName: 'cleanup-plan',
  query: ({ db, args, opts }) => {
    const plan = cleanupPlan(db, { scope: optionalStringArg(args, 0) });
    const wantsCheck = booleanOptionValue(opts, 'verify') || booleanOptionValue(opts, 'patch');
    if (!wantsCheck || isEmpty(plan)) return { plan };
    const verified = { ...verifyCleanup(db, plan), db };
    if (!verified.verification.ok) process.exitCode = 1;
    return { plan, verified };
  },
  emptyMessage: ({ plan }, { opts }) =>
    isEmpty(plan) && !booleanOptionValue(opts, 'patch') ? NOTHING_TO_CLEAN_UP : undefined,
  toJson: ({ plan, verified }, { opts }) => ({
    ...plan,
    verification: verified?.verification,
    patch: verified && booleanOptionValue(opts, 'patch') ? cleanupPatch(verified.db, verified.edits) : undefined,
  }),
  render: ({ plan, verified }, { opts }) => {
    if (!verified && isEmpty(plan)) return console.error(NOTHING_TO_CLEAN_UP);
    if (verified && booleanOptionValue(opts, 'patch')) {
      if (!verified.verification.ok) printVerification(verified.verification, console.error);
      else {
        console.error(`${summary(plan)} ${verdict(verified.verification)}`);
        process.stdout.write(cleanupPatch(verified.db, verified.edits));
      }
      return;
    }
    printPlan(plan, booleanOptionValue(opts, 'full') ? Infinity : FEW * 2);
    if (verified) printVerification(verified.verification, console.log);
    else console.log('To check it and get it as a patch: scip-query cleanup-plan --patch | git apply');
  },
});

const isEmpty = ({ files, declarations }: CleanupPlan): boolean => files.length + declarations.length === 0;

const summary = ({ files, declarations, loc }: CleanupPlan): string =>
  `${[files.length && count(files.length, 'file'), declarations.length && count(declarations.length, 'declaration')]
    .filter(Boolean)
    .join(' and ')} can go, ${count(loc, 'line')} in all.`;

function printPlan(plan: CleanupPlan, limit: number): void {
  console.log(summary(plan));
  if (plan.files.length > 0) {
    console.log('\nFiles to delete:');
    render.list(
      plan.files.slice(0, limit),
      ({ file, loc, usedBy }) => `  ${file}  (${count(loc, 'line')}${among('only used by', usedBy)})`,
    );
    if (plan.files.length > limit) console.log(`  … ${plan.files.length - limit} more. To list them all, add --full.`);
  }
  const shown = plan.declarations.slice(0, limit);
  if (shown.length > 0) console.log('\nDeclarations to delete:');
  let previous = '';
  for (const { file, startLine, endLine, name, usedBy } of shown) {
    if (file !== previous) render.list([file], (name) => `  ${name}`);
    previous = file;
    render.list(
      [name],
      (name) =>
        `    ${displayRange(startLine, endLine)}  ${name}${among('only used by', usedBy)
          .replace(', ', '  (')
          .concat(usedBy.length > 0 ? ')' : '')}`,
    );
  }
  if (plan.declarations.length > limit)
    console.log(`  … ${plan.declarations.length - limit} more. To list them all, add --full.`);
  console.log('');
}

function printVerification(verification: CleanupVerification, print: (line: string) => void): void {
  const { ok, dangling, checkers, unchecked } = verification;
  if (ok) return print(verdict(verification));
  print('Do not apply this as it is.');
  for (const { file, line, name } of dangling) print(`  ${file}:${line + 1} still needs ${name}`);
  for (const { checker, errors } of checkers) {
    if (errors.length > 0) print(`  ${checker} reports:`);
    for (const error of errors) print(`    ${error}`);
  }
  if (unchecked.length > 0) print(`  No checker is installed for ${unchecked.join(', ')}`);
}

function verdict({ editedFiles, checkedFiles, checkers }: CleanupVerification): string {
  const by = [...(checkedFiles > 0 ? ['the TypeScript compiler'] : []), ...checkers.map(({ checker }) => checker)];
  return `Checked with ${by.join(' and ')}: the ${count(editedFiles, 'changed file')} and the files that import them need nothing that goes.`;
}

export const cleanupQueryCommandDescriptors: CommandDescriptor[] = [
  {
    id: 'cleanup-plan',
    command: 'cleanup-plan [scope]',
    agent: agentContract(
      'What can be deleted together, and does the project still hold without it?',
      'files and declarations to delete, what alone used each of them, and a checked patch',
      ['path'],
      'bounded',
      'repository',
      commandOperation('repository-preview'),
    ),
    description: 'What to delete: unused files and code, and everything only they needed',
    options: withJsonOption([
      option('--verify', 'Check that nothing left behind needs what goes, with the compiler and nothing written'),
      option('--patch', 'Check it, then print it as a patch for git apply'),
      option('--full', 'Print every row instead of the first ones'),
    ]),
    renderShape: 'custom',
    docs: doc('Cleanup', ['scip-query cleanup-plan src/legacy', 'scip-query cleanup-plan --patch | git apply']),
    handler: handleCleanupPlan,
  },
  {
    id: 'dead',
    command: 'dead [scope]',
    agent: agentContract(
      'Which files and declarations does nothing need, or only tests?',
      'unused files and declarations, those only tests use, and needless exports',
      ['path'],
      'bounded',
      'repository',
    ),
    description: 'Files and code nothing uses, or only tests use',
    options: withJsonOption([
      option('--min-loc <n>', 'Leave out what is shorter than N lines', parseInteger, 1),
      option('--exports', 'Also list exports only their own file uses'),
      option('--full', 'Print every row instead of the first ones'),
    ]),
    renderShape: 'custom',
    docs: doc('Cleanup', ['scip-query dead', 'scip-query dead src/lib --min-loc 10']),
    handler: handleDead,
  },
];
