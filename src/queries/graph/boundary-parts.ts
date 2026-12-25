import type { ArchitectureConfig } from '../../domain/config-types.js';
import { classifyFile } from '../../domain/file-kind.js';
import type { ScipDatabase } from '../../storage/db.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';

/** Which part of a boundary a file belongs to: its folder, or itself where `subUnits` says so. */
export const partOf = (config: ArchitectureConfig, boundary: string): ((file: string) => string) =>
  config.boundaries.find(({ name }) => name === boundary)?.subUnits === 'file' ? (file) => file : directoryOf;

export function directoryOf(file: string): string {
  const cut = file.lastIndexOf('/');
  return cut === -1 ? '.' : file.slice(0, cut);
}

/**
 * True when a file exists to wire modules together rather than to hold logic:
 * a test, a structural entry point, or a barrel that only re-exports.
 *
 * The barrel test is deliberately content-aware. `classifyFile` decides
 * "barrel" from the path alone, which labels any `index.ts` a barrel — including
 * modules like `src/language-parsers/index.ts` that carry real caching logic.
 * Excluding those by name hides genuine cycles, so a barrel only counts as
 * bookkeeping when the index records no definitions of its own inside it.
 */
export function isModuleHierarchyFile(db: ScipDatabase, file: string): boolean {
  const kind = classifyFile(file);
  if (kind === 'test' || kind === 'entry') return true;
  if (kind !== 'barrel') return false;
  return getDefinitionsForFile(db, file).length === 0;
}
