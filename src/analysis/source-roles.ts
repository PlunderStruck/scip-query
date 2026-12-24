import type { ArchitectureConfig } from '../domain/config-types.js';
import { matchesPathGlob } from '../domain/path-glob.js';
import { classifyFile } from '../source/primitives/file-kind.js';

export interface SourceSelection {
  /** Only files at or below this path. A folder that is left out by default counts when named here. */
  scope?: string;
  includeTests?: boolean;
  /** Also generated files, and copies of other projects. */
  includeGenerated?: boolean;
}

export type LeftOut = 'test' | 'generated';

const TEST_SUPPORT = /(?:^|\/)(?:fixtures|benchmarks)(?:\/|$)/;
const GENERATED = new RegExp(
  [
    String.raw`(?:^|/)(?:__generated__|generated|vendor|third_party|third-party)(?:/|$)`,
    String.raw`\.d\.[cm]?ts$`,
    // Migration journals, snapshots and schema dumps, which their tool rewrites.
    String.raw`(?:^|/)(?:migrations?/meta|drizzle/meta|prisma/migrations)/`,
    String.raw`(?:^|/)(?:_journal\.json|migration_lock\.toml)$`,
    String.raw`(?:^|/)(?:migrations?|drizzle)/(?:[^/]+\.sql|(?:schema|relations)\.[cm]?[jt]s)$`,
    String.raw`(?:^|/)[^/]*(?:snapshot|\.generated|\.gen)\.[a-z0-9]+$`,
  ].join('|'),
  'i',
);
const AGENT_NOTES = /^(?:docs|agent_docs|\.agents|\.claude|\.codex)\//;

/** Whether a tool rewrites the file, so that what it holds says something about the tool. */
export const isGenerated = (file: string): boolean => GENERATED.test(file);

export function sourceRole(file: string, architecture?: ArchitectureConfig): LeftOut | null {
  if (GENERATED.test(file) || AGENT_NOTES.test(file)) return 'generated';
  if (classifyFile(file) === 'test' || TEST_SUPPORT.test(file)) return 'test';
  return architecture?.testPaths?.some((pattern) => matchesPathGlob(pattern, file)) ? 'test' : null;
}

/** Decides which files a report covers, and remembers how many it left out and why. */
export class SourceScope {
  readonly leftOut: Record<LeftOut, number> = { test: 0, generated: 0 };
  readonly #selected = new Map<string, boolean>();
  readonly #folder: string;

  constructor(
    private readonly selection: SourceSelection,
    private readonly architecture?: ArchitectureConfig,
  ) {
    const scope = (selection.scope ?? '').replaceAll('\\', '/').replace(/^\.\/|\/$/g, '');
    this.#folder = scope === '.' ? '' : scope;
  }

  /** Whether findings about the file are wanted. */
  has(file: string): boolean {
    return this.covers(file) && this.isBelowScope(file);
  }

  /** The same for the whole project, for rules that compare files with each other. */
  covers(file: string): boolean {
    const known = this.#selected.get(file);
    if (known !== undefined) return known;
    const role = sourceRole(file, this.architecture);
    const selected =
      role === null ||
      (role === 'test' ? this.selection.includeTests : this.selection.includeGenerated) === true ||
      (this.#folder !== '' && this.isBelowScope(file) && sourceRole(this.#folder + '/', this.architecture) === role);
    if (!selected) this.leftOut[role!]++;
    this.#selected.set(file, selected);
    return selected;
  }

  private isBelowScope(file: string): boolean {
    return this.#folder === '' || file === this.#folder || file.startsWith(`${this.#folder}/`);
  }
}
