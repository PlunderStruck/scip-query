/** Unused functions and values in languages whose index comes from another indexer, which shows references but not imports. */
import { entryRoots, type EntryRoots } from '../../analysis/entry-roots.js';
import { projectFiles } from '../../platform/project-listing.js';
import { isPublicPythonName } from '../../analysis/python-package-surface.js';
import { isRustPublicLibrarySymbol } from '../../analysis/rust-package-surface.js';
import { isUsedImplicitly } from '../../analysis/rust-implicit-use.js';
import { sourceRole } from '../../analysis/source-roles.js';
import type { IndexedDefinition } from '../../domain/types.js';
import { getSourceLines, hasSuppressionCommentCategory, readSourceTextUncached } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import { definitionsWhere } from '../../symbols/definition-catalog.js';
import {
  isFunctionLikeSymbol,
  isInRustTestModule,
  isRustTraitImplMember,
  nameInFile,
} from '../../symbols/symbol-parser.js';
import type { UnusedDeclaration } from './unused.js';

/** Languages where a method can be called on something whose type its indexer does not know. */
const DYNAMIC = /\.(?:pyi?|rb|php|clj[cs]?)$/;

/** Files of other languages that may name Rust or Python code in a string: `invoke('open_file')`, `app = "server:run"`. */
const MAY_NAME_CODE = /\.(?:rs|py|toml|cfg|[cm]?[jt]sx?|vue|svelte)$|(?:^|\/)Procfile$/;

export function unusedByReference(db: ScipDatabase): UnusedDeclaration[] {
  const configured = entryRoots(db.config);
  const unreferenced = definitionsWhere(
    db,
    `d.hash IS NULL AND NOT EXISTS (SELECT 1 FROM mentions m WHERE m.symbol_id = gs.id AND (m.role & 3) = 0)`,
  ).filter((definition) => isCandidate(db, definition, configured));
  if (unreferenced.length === 0) return [];
  const named = namesInStrings(db, new Set(unreferenced.map(({ leaf }) => leaf)));
  const repeated = repeatedNames(
    db,
    new Set(unreferenced.filter((one) => DYNAMIC.test(one.relativePath)).map(({ leaf }) => leaf)),
  );
  return unreferenced
    .filter(({ leaf, relativePath }) => !named.has(leaf) && !(DYNAMIC.test(relativePath) && repeated.has(leaf)))
    .map(({ relativePath, startLine, endLine, symbol, symbolId }) => ({
      file: relativePath,
      startLine,
      endLine,
      loc: endLine - startLine + 1,
      symbol,
      symbolId,
      name: nameInFile(symbol),
      exported: false,
    }));
}

function isCandidate(db: ScipDatabase, definition: IndexedDefinition, configured: EntryRoots): boolean {
  const { relativePath: file, symbol, leaf, startLine, startChar = 0 } = definition;
  if (!(isFunctionLikeSymbol(symbol) || symbol.endsWith('.')) || sourceRole(file, db.config.architecture)) return false;
  if (configured.hasFile(file) || configured.hasSymbol(symbol)) return false;
  // Run by the system, by `new`, or by an operator.
  if (leaf === 'main' || leaf === '<constructor>' || /^__.+__$/.test(leaf)) return false;
  if (hasSuppressionCommentCategory(db, file, startLine, 'dead')) return false;
  if (file.endsWith('.rs')) {
    if (isRustTraitImplMember(symbol) || isInRustTestModule(symbol) || /(?:^|\/)build\.rs$/.test(file)) return false;
    return !isRustPublicLibrarySymbol(db, symbol, file) && !isUsedImplicitly(db, file, startLine, startChar);
  }
  // A field belongs to its type, and a decorator or annotation hands the declaration to someone else.
  if (!definition.isFunctionLike && definition.parentTypeName) return false;
  if (/\.pyi?$/.test(file) && isPublicPythonName(db, file, symbol)) return false;
  const lines = getSourceLines(db, file);
  if ([lines[startLine - 1], lines[startLine]].some((line) => /^\s*(?:@|\[)/.test(line ?? ''))) return false;
  // Other modules may import an exported Go name.
  return !file.endsWith('.go') || /^[a-z_]/.test(leaf) || /(?:^|\/)(?:cmd|internal)\//.test(file);
}

function namesInStrings(db: ScipDatabase, wanted: ReadonlySet<string>): Set<string> {
  const found = new Set<string>();
  for (const file of projectFiles(db.config.projectRoot)) {
    if (!MAY_NAME_CODE.test(file)) continue;
    for (const [, name] of readSourceTextUncached(db, file).matchAll(/["'`:.]([A-Za-z_]\w*)["'`]/g))
      if (wanted.has(name!)) found.add(name!);
  }
  return found;
}

/** Names written more than once in the files of dynamic languages, tests and unindexed files included. */
function repeatedNames(db: ScipDatabase, wanted: ReadonlySet<string>): Set<string> {
  const once = new Set<string>();
  const repeated = new Set<string>();
  if (wanted.size === 0) return repeated;
  for (const file of projectFiles(db.config.projectRoot)) {
    if (!DYNAMIC.test(file)) continue;
    for (const [name] of readSourceTextUncached(db, file).matchAll(/[A-Za-z_]\w*/g))
      if (wanted.has(name)) (once.has(name) ? repeated : once).add(name);
  }
  return repeated;
}
