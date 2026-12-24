// ── Indexed-symbol Types (shared by path-resolver / symbol-lookup /
//    definition-catalog / symbol evidence modules) ───────────────────

/**
 * A symbol's location in the SCIP index. The minimum data needed to
 * identify a definition: which document it lives in, which lines it
 * spans, and the global symbol id. Used as a lightweight handle when
 * the caller doesn't need the symbol's textual name or path.
 */
interface SymbolLocation {
  documentId: number;
  startLine: number;
  startChar?: number;
  endLine: number;
  endChar?: number;
  symbolId: number;
}

/**
 * A SymbolLocation plus the human-readable bits: the SCIP symbol string
 * and the document's relative path. Returned by lookup helpers like
 * `findFirstSymbolMatch` so callers don't have to round-trip through the
 * documents table to get a path or symbol name.
 */
export interface SymbolMatch extends SymbolLocation {
  symbol: string;
  relativePath: string;
}

interface SymbolResolutionCandidate {
  symbol: string;
  shortName: string;
  relativePath: string;
  startLine: number;
}

export interface SymbolResolution {
  match: SymbolMatch | null;
  candidates: SymbolResolutionCandidate[];
  total: number;
}

/**
 * A full definition record: SymbolMatch plus per-symbol metadata
 * (leaf name, parent type, kind, documentation, enclosing symbol).
 * Used by the catalog APIs (`getDefinitionsForFile`, `getAllDefinitions`,
 * `getScopedDefinitions`) so consumers don't have to re-derive any of
 * these per-record.
 */
export interface IndexedDefinition extends SymbolMatch {
  leaf: string;
  parentTypeName: string | null;
  isFunctionLike: boolean;
  isTypeLike: boolean;
  kind: number | null;
  documentation: string | null;
  enclosingSymbol: string | null;
  /** Whether its own file exports it by name; null when the indexer of its language does not say. */
  exported: boolean | null;
}

/**
 * Internal scoring shape used by `path-resolver` to rank document path
 * candidates against a user-supplied file pattern. Not part of any
 * public CLI interface.
 */
// scip-query: ignore-stale — exported path-resolution scoring record kept as
// part of the public domain type surface for downstream analysis tools.
export interface DocumentPathCandidate {
  relativePath: string;
  score: number;
}

// ── Source-import / source-export records ─────────────────────────
// Owned here (not in language-parsers/) so any module — query, parser,
// resolver — can reference them without going back through the parser
// registry and re-introducing a cycle.

// ── SCIP Symbol Grammar Types ──────────────────────────────

/** Parsed components of a SCIP symbol string */
// scip-query: ignore-stale — exported SCIP grammar record returned by
// parseSymbol; callers use it to inspect parsed global symbol identity.
export interface ScipSymbol {
  /** The indexer scheme (e.g. "scip-typescript", "scip-java", "rust-analyzer") */
  scheme: string;
  /** Package manager (e.g. "npm", "maven", "cargo") */
  manager: string;
  /** Package name (e.g. "@vega/api", "com.example/mylib") */
  packageName: string;
  /** Package version */
  version: string;
  /** Descriptor chain — the path to the symbol within the file */
  descriptors: ScipDescriptor[];
  /** The raw, unparsed symbol string */
  raw: string;
}

export interface ScipDescriptor {
  name: string;
  suffix: DescriptorSuffix;
}

export type DescriptorSuffix =
  | 'namespace' // /
  | 'type' // #
  | 'term' // .
  | 'method' // ().
  | 'type-param' // [
  | 'parameter' // ()
  | 'meta' // :
  | 'macro'; // !

/** A local symbol (file-scoped, no cross-file identity) */
// scip-query: ignore-stale — exported SCIP grammar record returned by
// parseSymbol for file-local symbols.
export interface ScipLocalSymbol {
  kind: 'local';
  id: string;
  raw: string;
}
