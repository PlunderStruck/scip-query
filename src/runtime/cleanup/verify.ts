/** Checks that taking out unused code leaves nothing broken behind, and writes it as a patch. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import type { Removable } from '../../queries/cleanup/removable.js';
import { readSourceTextUncached } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import type { FileEdits } from './kept-loads.js';
import { danglingNames, type DanglingName } from './name-check.js';
import { checkWithTools, detectCheckers, type CheckerOutcome } from './project-checkers.js';
import { filesAtRisk, goneNames, removalEdits } from './removal-edits.js';

export interface CleanupVerification {
  /** Whether everything the plan touches was checked and nothing was found. */
  ok: boolean;
  editedFiles: number;
  /** TypeScript and JavaScript files the compiler looked at. */
  checkedFiles: number;
  /** Where something the plan removes is still needed. */
  dangling: DanglingName[];
  /** What the project's own checks say about other languages. */
  checkers: CheckerOutcome[];
  /** Edited files nothing checked. */
  unchecked: string[];
}

const COMPILED = /\.[cm]?[jt]sx?$/;

export function verifyCleanup(
  db: ScipDatabase,
  plan: Removable,
): { verification: CleanupVerification; edits: FileEdits } {
  const { projectRoot } = db.config;
  const edits = removalEdits(db, plan);
  const gone = goneNames(db, plan, edits);
  const atRisk = filesAtRisk(db, edits, gone).filter((file) => COMPILED.test(file));
  const dangling = atRisk.length === 0 ? [] : danglingNames(projectRoot, edits, atRisk, tsconfigs(db), gone);
  const others = [...edits.keys()].filter((file) => !COMPILED.test(file));
  const available = others.length === 0 ? [] : detectCheckers(projectRoot);
  const checkers = checkWithTools(projectRoot, edits, available);
  const unchecked = others.filter((file) => !available.some(({ covers }) => covers.includes(extname(file))));
  const ok = dangling.length === 0 && unchecked.length === 0 && checkers.every(({ errors }) => errors.length === 0);
  return {
    verification: { ok, editedFiles: edits.size, checkedFiles: atRisk.length, dangling, checkers, unchecked },
    edits,
  };
}

/** The tsconfig that each file goes by. */
function tsconfigs(db: ScipDatabase): Map<string, string> {
  const rows = db.all<{ file: string; settings: string }>(
    'SELECT relative_path AS file, settings FROM documents WHERE settings IS NOT NULL',
  );
  return new Map(rows.map(({ file, settings }) => [file, settings]));
}

/** The edits as a patch for `git apply`. */
export function cleanupPatch(db: ScipDatabase, edits: FileEdits): string {
  const folder = mkdtempSync(join(tmpdir(), 'scip-query-patch-'));
  try {
    const write = (side: 'a' | 'b', file: string, text: string): void => {
      const path = join(folder, side, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    for (const side of ['a', 'b']) mkdirSync(join(folder, side));
    for (const [file, text] of edits) {
      write('a', file, readSourceTextUncached(db, file));
      if (text !== null) write('b', file, text);
    }
    // Its exit status says whether there are differences.
    const { stdout, error } = spawnSync(
      'git',
      ['-c', 'core.quotepath=off', 'diff', '--no-index', '--no-prefix', 'a', 'b'],
      {
        cwd: folder,
        encoding: 'utf-8',
        maxBuffer: 256 * 1024 * 1024,
      },
    );
    if (error) throw error;
    return stdout;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
