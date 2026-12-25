import { matchesPathGlob } from '../domain/path-glob.js';
import { classifyFile } from '../domain/file-kind.js';
import type { ScipDatabase } from '../storage/db.js';
import type { FileImport } from '../storage/file-imports.js';
import { pathScope } from '../storage/scip-documents.js';
import { isGenerated } from './generated.js';

export interface SourceSelection {
  /** Only files at or below these paths, which must exist. A folder that is left out by default counts when named here. */
  paths?: readonly string[];
  includeTests?: boolean;
  /** Also generated files, and copies of other projects. */
  includeGenerated?: boolean;
}

export type LeftOut = 'test' | 'generated';

const TEST_SUPPORT = /(?:^|\/)(?:fixtures|benchmarks)(?:\/|$)/;
const AGENT_NOTES = /^(?:docs|agent_docs|\.agents|\.claude|\.codex)\//;

/** Why reports leave out a file, if they do. */
export const sourceRole = (db: ScipDatabase, file: string): LeftOut | null =>
  isTest(db, file) ? 'test' : isGeneratedOrNotes(db, file) ? 'generated' : null;

function isTest(db: ScipDatabase, file: string): boolean {
  if (classifyFile(file) === 'test' || TEST_SUPPORT.test(file)) return true;
  return db.config.architecture?.testPaths?.some((pattern) => matchesPathGlob(pattern, file)) === true;
}

const isGeneratedOrNotes = (db: ScipDatabase, file: string): boolean => AGENT_NOTES.test(file) || isGenerated(db, file);

const among = (imports: readonly FileImport[], isIn: (file: string) => boolean): FileImport[] =>
  imports.filter(({ file, target }) => isIn(file) && (!target || isIn(target)));

/** Decides which files a report covers, and remembers how many it left out and why. */
export class SourceScope {
  readonly leftOut: Record<LeftOut, number> = { test: 0, generated: 0 };
  readonly #reasons = new Map<string, LeftOut | null>();
  readonly #isBelow: (file: string) => boolean;

  /** `others` are files that count although the index does not have them. */
  constructor(
    private readonly db: ScipDatabase,
    private readonly selection: SourceSelection,
    others?: readonly string[],
  ) {
    this.#isBelow = pathScope(db, selection.paths, others);
  }

  /** Whether findings about the file are wanted. */
  has(file: string): boolean {
    return this.covers(file) && this.#isBelow(file);
  }

  /** The same for the whole project, for rules that compare files with each other. */
  covers(file: string): boolean {
    return this.#reasonAgainst(file) === null;
  }

  /** Imports between files of the report. */
  importsAmong = (imports: readonly FileImport[]): FileImport[] => among(imports, (file) => this.covers(file));

  /** Those between files that take part when the program runs, whoever wrote them. */
  loadsAmong = (imports: readonly FileImport[]): FileImport[] =>
    among(imports, (file) => this.#reasonAgainst(file) !== 'test');

  #reasonAgainst(file: string): LeftOut | null {
    const known = this.#reasons.get(file);
    if (known !== undefined) return known;
    const { includeTests, includeGenerated } = this.selection;
    const reason =
      !includeTests && isTest(this.db, file) && !this.#isAskedFor(file, isTest)
        ? 'test'
        : !includeGenerated && isGeneratedOrNotes(this.db, file) && !this.#isAskedFor(file, isGeneratedOrNotes)
          ? 'generated'
          : null;
    if (reason) this.leftOut[reason]++;
    this.#reasons.set(file, reason);
    return reason;
  }

  /** Whether somebody named the file, or a folder that is about such files. */
  #isAskedFor(file: string, isSuch: (db: ScipDatabase, path: string) => boolean): boolean {
    const isNamed = (path: string): boolean =>
      isSuch(this.db, `${path}/`) || path.split(/[\\/]/).at(-1) === file.split('/').at(-1);
    return this.#isBelow(file) && (this.selection.paths ?? []).some(isNamed);
  }
}
