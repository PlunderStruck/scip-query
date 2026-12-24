import type { ScipDatabase } from '../../storage/db.js';
import { fileHistory, type FileHistory } from '../../analysis/git-history.js';
import { changesWithEverything } from '../cleanup/co-change.js';
import { affected, type AffectedResult } from '../graph/affected.js';
import { callGraph, usersOf, type CallEdge } from '../navigation/call-graph.js';
import { deps, rdeps } from '../navigation/deps.js';
import { possibleRefs, refs, relatedMembers, type RelatedMember } from '../navigation/refs.js';
import { fileDependencyPaths } from '../../symbols/file-dep-graph.js';
import { resolveTarget } from '../../symbols/target.js';
import { getSourceLines } from '../../source/source-text.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { referencingFiles } from '../../symbols/symbol-references.js';
import { declaredSignature } from '../../storage/scip-rows.js';
import { leafName, nameInFile } from '../../symbols/symbol-parser.js';
import type { IndexedDefinition, SymbolMatch } from '../../domain/types.js';

export interface ContextOptions {
  /** How many steps of indirect callers to follow. */
  impactDepth?: number;
  /** Only indirect callers in files at or below this path. */
  scope?: string;
}

/** One end of a call, with the source line at its site. */
export interface ContextEdge extends CallEdge {
  code: string;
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
  /** Who uses it: `use` is a caller that names it without calling it, as all do that use a type or a constant. */
  callers: ContextEdge[];
  callees: ContextEdge[];
  /** Files that import or re-export it and are not among the callers. */
  handedOnBy: string[];
  /** Lines that use the name on a value whose type is not known. */
  possible: { relativePath: string; line: number }[];
  /** The same member in the interfaces and classes above and below its own. */
  related: RelatedMember[];
  /** Code reached through the direct callers, by number of steps. */
  indirect: AffectedResult[];
  history: FileHistory | null;
}

export interface FileContext {
  kind: 'file';
  file: string;
  exports: ContextExport[];
  /** Top-level definitions nothing outside the file uses, without their members. */
  internal: string[];
  imports: string[];
  importedBy: string[];
  history: FileHistory | null;
}

export interface ModuleContext {
  kind: 'module';
  files: string[];
  /** Without the members of classes and types, which the context of a file has. */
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
  const callers = usersOf(db, match).map((edge) => withCode(db, edge));
  const direct = new Set(callers.map(({ symbol }) => symbol));
  const users = new Set(callers.map(({ file }) => file));
  const naming = refs(db, match.symbol).filter(({ use }) => use === 'import' || use === 'export');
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
    callees: (graph?.callees ?? []).map((edge) => withCode(db, edge)),
    handedOnBy: [...new Set(naming.map(({ relativePath }) => relativePath))].filter((file) => !users.has(file)),
    possible: possibleRefs(db, match.symbol),
    related: relatedMembers(db, match.symbol),
    indirect: affected(db, match.symbol, { maxDepth: opts.impactDepth ?? 3, scope: opts.scope }).rows.filter(
      ({ symbol, depth }) => depth > 1 && !direct.has(symbol),
    ),
    history: projectFileHistory(db, match.relativePath),
  };
}

const withCode = (db: ScipDatabase, edge: CallEdge): ContextEdge => ({
  ...edge,
  code: (getSourceLines(db, edge.site.file)[edge.site.line] ?? '').trim(),
});

function fileContext(db: ScipDatabase, file: string): FileContext {
  const definitions = topLevelDefinitions(db, file);
  const exports = usedOutside(db, definitions, new Set([file]));
  const used = new Set(exports.map(({ symbol }) => symbol));
  return {
    kind: 'file',
    file,
    exports,
    internal: definitions
      .filter((one) => !used.has(one.symbol) && !isMember(one))
      .map(({ symbol }) => nameInFile(symbol)),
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
      files.flatMap((file) => topLevelDefinitions(db, file)).filter((one) => !isMember(one)),
      new Set(files),
    ),
    imports: fileDependencyPaths(db, 'forward', files),
    importedBy: fileDependencyPaths(db, 'reverse', files),
  };
}

const isMember = ({ symbol }: IndexedDefinition): boolean => nameInFile(symbol).includes('.');

/** What stands in no function, members of classes and types included. */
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
