import type { ScipDatabase } from '../../storage/db.js';
import { fileHistory, type FileHistory } from '../../analysis/git-history.js';
import { changesWithEverything } from '../cleanup/co-change.js';
import { affected, type AffectedResult } from '../graph/affected.js';
import { callGraph, type CallGraphEvidenceRow } from '../navigation/call-graph.js';
import { deps, rdeps } from '../navigation/deps.js';
import { fileDependencyPaths } from '../../symbols/graph/file-dep-graph.js';
import { resolveTarget } from '../internal/file-resolution.js';
import { getSourceLines } from '../../source/primitives/source-text.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { referencingFiles } from '../../symbols/references/symbol-references.js';
import { declaredSignature } from '../../storage/scip-rows.js';
import { leafName, nameInFile } from '../../symbols/symbol-parser.js';
import type { IndexedDefinition, SymbolMatch } from '../../domain/types.js';

export interface ContextOptions {
  /** How many steps of indirect callers to follow. */
  impactDepth?: number;
  /** Keep only indirect callers in files whose path contains this text. */
  scope?: string;
}

/** One end of a call edge, with the source line that proves it. */
export interface ContextEdge {
  symbol: string;
  /** Name within its file; `(module level)` for code outside any declaration. */
  name: string;
  file: string;
  /** Zero-based line of the call or use. */
  line: number;
  code: string;
  relationship: CallGraphEvidenceRow['relationship'];
}

/** A definition other files use. */
export interface ContextExport {
  symbol: string;
  name: string;
  file: string;
  startLine: number;
  endLine: number;
  signature: string | null;
  usedBy: string[];
}

export interface SymbolContext {
  kind: 'symbol';
  symbol: string;
  name: string;
  file: string;
  startLine: number;
  endLine: number;
  signature: string | null;
  source: string;
  callers: ContextEdge[];
  callees: ContextEdge[];
  /** Code reached through the direct callers, by number of steps. */
  indirect: AffectedResult[];
  history: FileHistory | null;
}

export interface FileContext {
  kind: 'file';
  file: string;
  exports: ContextExport[];
  /** Top-level definitions nothing outside the file uses. */
  internal: string[];
  imports: string[];
  importedBy: string[];
  history: FileHistory | null;
}

export interface ModuleContext {
  kind: 'module';
  files: string[];
  exports: ContextExport[];
  imports: string[];
  importedBy: string[];
}

export type RepositoryContext = SymbolContext | FileContext | ModuleContext;

/**
 * What to know before changing a symbol, a file or a folder: what it is, who
 * uses it and what it uses. Returns null when the target matches nothing.
 */
export function repositoryContext(
  db: ScipDatabase,
  target: string,
  opts: ContextOptions = {},
): RepositoryContext | null {
  const found = resolveTarget(db, target);
  if (!found) return null;
  if ('symbol' in found) return symbolContext(db, found.symbol, opts);
  const [file, ...others] = found.files;
  return others.length === 0 ? fileContext(db, file!) : moduleContext(db, found.files);
}

function symbolContext(db: ScipDatabase, match: SymbolMatch, opts: ContextOptions): SymbolContext {
  const graph = callGraph(db, match.symbol);
  const callers = (graph?.callers ?? []).map((row) => contextEdge(db, row, row.file));
  const direct = new Set(callers.map(({ symbol }) => symbol));
  return {
    kind: 'symbol',
    symbol: match.symbol,
    name: nameInFile(match.symbol),
    file: match.relativePath,
    startLine: match.startLine,
    endLine: match.endLine,
    signature: declaredSignature(
      getDefinitionsForFile(db, match.relativePath).find(({ symbolId }) => symbolId === match.symbolId)
        ?.documentation ?? null,
    ),
    source: getSourceLines(db, match.relativePath)
      .slice(match.startLine, match.endLine + 1)
      .join('\n'),
    callers,
    callees: (graph?.callees ?? []).map((row) => contextEdge(db, row, match.relativePath)),
    indirect: affected(db, match.symbol, { maxDepth: opts.impactDepth ?? 3, scope: opts.scope }).rows.filter(
      ({ symbol, depth }) => depth > 1 && !direct.has(symbol),
    ),
    history: projectFileHistory(db, match.relativePath),
  };
}

/** `site` is the file holding the call: the caller's own file, or the target's for a callee. */
function contextEdge(db: ScipDatabase, row: CallGraphEvidenceRow, site: string): ContextEdge {
  return {
    symbol: row.symbol,
    name: row.symbol === row.file ? '(module level)' : nameInFile(row.symbol),
    file: row.file,
    line: row.line,
    code: (getSourceLines(db, site)[row.line] ?? '').trim(),
    relationship: row.relationship,
  };
}

function fileContext(db: ScipDatabase, file: string): FileContext {
  const definitions = topLevelDefinitions(db, file);
  const exports = usedOutside(db, definitions, new Set([file]));
  const used = new Set(exports.map(({ symbol }) => symbol));
  return {
    kind: 'file',
    file,
    exports,
    internal: definitions.filter(({ symbol }) => !used.has(symbol)).map(({ symbol }) => nameInFile(symbol)),
    imports: deps(db, file).map(({ relativePath }) => relativePath),
    importedBy: rdeps(db, file).map(({ relativePath }) => relativePath),
    history: projectFileHistory(db, file),
  };
}

function moduleContext(db: ScipDatabase, files: readonly string[]): ModuleContext {
  return {
    kind: 'module',
    files: [...files].sort(),
    exports: usedOutside(
      db,
      files.flatMap((file) => topLevelDefinitions(db, file)),
      new Set(files),
    ),
    imports: fileDependencyPaths(db, 'forward', files),
    importedBy: fileDependencyPaths(db, 'reverse', files),
  };
}

function topLevelDefinitions(db: ScipDatabase, file: string): IndexedDefinition[] {
  return getDefinitionsForFile(db, file)
    .filter(
      ({ enclosingSymbol, symbol }) => !enclosingSymbol && !/(?:\/|__init__:)$/.test(symbol) && leafName(symbol) !== '',
    )
    .sort((left, right) => left.startLine - right.startLine);
}

function usedOutside(
  db: ScipDatabase,
  definitions: readonly IndexedDefinition[],
  inside: ReadonlySet<string>,
): ContextExport[] {
  const users = referencingFiles(db, definitions, (file) => inside.has(file));
  return definitions
    .flatMap((definition) => {
      const usedBy = users.get(definition.symbolId);
      if (!usedBy) return [];
      return {
        symbol: definition.symbol,
        name: nameInFile(definition.symbol),
        file: definition.relativePath,
        startLine: definition.startLine,
        endLine: definition.endLine,
        signature: declaredSignature(definition.documentation),
        usedBy: [...usedBy].sort(),
      };
    })
    .sort((left, right) => right.usedBy.length - left.usedBy.length);
}

function projectFileHistory(db: ScipDatabase, file: string): FileHistory | null {
  return fileHistory(db.config.projectRoot, file, (other) => !changesWithEverything(other));
}
