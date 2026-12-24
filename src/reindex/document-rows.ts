/**
 * One indexed file, ready to store. Its symbols are numbered by their position
 * in `symbols`, so the single database writer only assigns ids and inserts.
 */
export interface DocumentRows {
  path: string;
  language: string;
  /** Every project-wide symbol the file mentions. */
  symbols: string[];
  /** What the file says about each symbol it declares, `null` where it is only mentioned. */
  declared: (DeclaredSymbol | null)[];
  /** The symbol that stands for the file, when its language has one. */
  own: number | null;
  /** `[symbol, startLine, startCharacter, endLine, endCharacter]` for each declaration. */
  bodies: Int32Array;
  chunks: OccurrenceChunk[];
  imports: DocumentImport[];
}

export interface DeclaredSymbol {
  documentation: string | null;
  kind?: number;
  enclosingSymbol?: string;
}

/** A run of whole lines holding about {@link CHUNK_OCCURRENCES} occurrences. */
export interface OccurrenceChunk {
  startLine: number;
  endLine: number;
  /** Written by `encodeOccurrences`. */
  occurrences: Uint8Array;
  /** `[symbol, role]` pairs, each distinct pair once. */
  mentions: Int32Array;
}

export const CHUNK_OCCURRENCES = 200;

/** One place where a file names another module. */
export interface DocumentImport {
  line: number;
  form: 'import' | 'dynamic-import';
  typesOnly: boolean;
  specifier: string;
  /** The project file it leads to, or `null` for an installed package. */
  target: string | null;
}
