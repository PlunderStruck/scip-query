/**
 * `qualifier`: `ns` in `ns.member`, where the use is of the member.
 * `key`: a property where a value is made, as `name` in `{ name: 1 }` or `<Tag name="1">`.
 * `type`: only a type says it, so that nothing is left of it when the code runs.
 * `super-call`: `save` in `super.save()`, which runs the method above and never one of a class below.
 * `decorator`: `Post` in `@Post('/pay')`, which runs with the class, and not when what it stands before is called.
 */
export type UseForm =
  | 'call'
  | 'super-call'
  | 'construct'
  | 'render'
  | 'import'
  | 'export'
  | 'qualifier'
  | 'key'
  | 'type'
  | 'decorator'
  | 'reference';

export interface OccurrenceSpan {
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
  definition: boolean;
  /** How the name is used. A definition has none. */
  form?: UseForm;
}

/** One token of a chunk: the id of its symbol in `global_symbols`, or `local N` for one that stays in the file. */
export interface StoredOccurrence extends OccurrenceSpan {
  symbol: number | string;
}

/** One token to store. Its symbol is a number of the project, or of the file for a `local` one. */
interface NumberedOccurrence {
  range: readonly [startLine: number, startCharacter: number, endLine: number, endCharacter: number];
  defines: boolean;
  form: UseForm;
  symbol: number;
  local: boolean;
}

/** Fixtures store one byte where an index without occurrences has nothing to say. */
const PLACEHOLDER_BYTES = 1;
/** First byte of every chunk, the version of this format. */
const CHUNK_FORMAT = 1;

const holdsOccurrences = (blobBytes: number): boolean => blobBytes > PLACEHOLDER_BYTES;

/** `null` when the blob holds nothing readable. `wanted` leaves out other symbols before they cost anything. */
export function decodeOccurrences(
  blob: Uint8Array | null,
  wanted?: (symbol: number | string) => boolean,
): StoredOccurrence[] | null {
  if (!blob || !holdsOccurrences(blob.length)) return null;
  try {
    return blob[0] === CHUNK_FORMAT ? readChunk(blob, wanted) : null;
  } catch {
    return null;
  }
}

/** Variable-length integers, seven bits a byte, the most significant first. */
class ChunkReader {
  at = 1;

  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.at >= this.bytes.length;
  }

  next(): number {
    let value = 0;
    for (;;) {
      const byte = this.bytes[this.at++];
      if (byte === undefined) throw new Error('Truncated chunk.');
      value = value * 128 + (byte & 0x7f);
      if (byte < 0x80) return value;
    }
  }
}

const LOCAL_SYMBOL = 1;
const EXTENT_MULTILINE = 1;
/** Bits of the extent below the length: multi-line, and four for the form. */
const EXTENT_LENGTH = 32;
/** The first stands for a definition. */
const FORMS: readonly (UseForm | undefined)[] = [
  undefined,
  'reference',
  'call',
  'construct',
  'render',
  'import',
  'export',
  'qualifier',
  'key',
  'type',
  'decorator',
  'super-call',
];

function readChunk(bytes: Uint8Array, wanted?: (symbol: number | string) => boolean): StoredOccurrence[] {
  const reader = new ChunkReader(bytes);
  const occurrences: StoredOccurrence[] = [];
  let line = 0;
  let column = 0;
  while (!reader.done) {
    const lines = reader.next();
    const columns = reader.next();
    line += lines;
    column = lines === 0 ? column + columns : columns;
    const extent = reader.next();
    const endColumn = Math.floor(extent / EXTENT_LENGTH);
    const spansLines = (extent & EXTENT_MULTILINE) !== 0;
    const endLine = spansLines ? line + reader.next() : line;
    const reference = reader.next();
    const symbol = reference & LOCAL_SYMBOL ? `local ${reference >>> 1}` : reference >>> 1;
    if (wanted && !wanted(symbol)) continue;
    const form = FORMS[(extent >>> 1) & 15];
    occurrences.push({
      symbol,
      startLine: line,
      startChar: column,
      endLine,
      endChar: spansLines ? endColumn : column + endColumn,
      definition: form === undefined,
      form,
    });
  }
  return occurrences;
}

/** Store occurrences sorted by position. The engine writes the same bytes. */
export function encodeOccurrences(occurrences: readonly NumberedOccurrence[]): Uint8Array {
  const out: number[] = [CHUNK_FORMAT];
  let line = 0;
  let column = 0;
  for (const { range, defines, form, symbol, local } of occurrences) {
    const [startLine, startCharacter, endLine, endCharacter] = range;
    pushInteger(out, startLine - line);
    pushInteger(out, startLine === line ? startCharacter - column : startCharacter);
    line = startLine;
    column = startCharacter;
    const spansLines = endLine !== startLine;
    const flags = (defines ? 0 : FORMS.indexOf(form) << 1) | (spansLines ? EXTENT_MULTILINE : 0);
    pushInteger(out, (spansLines ? endCharacter : endCharacter - startCharacter) * EXTENT_LENGTH + flags);
    if (spansLines) pushInteger(out, endLine - startLine);
    pushInteger(out, symbol * 2 + (local ? LOCAL_SYMBOL : 0));
  }
  return Uint8Array.from(out);
}

/** The same chunk for a database that gives its symbols other ids. */
export function renumberChunk(bytes: Uint8Array, idOf: (id: number) => number): Uint8Array {
  const reader = new ChunkReader(bytes);
  const out: number[] = [CHUNK_FORMAT];
  while (!reader.done) {
    pushInteger(out, reader.next());
    pushInteger(out, reader.next());
    const extent = reader.next();
    pushInteger(out, extent);
    if (extent & EXTENT_MULTILINE) pushInteger(out, reader.next());
    const reference = reader.next();
    pushInteger(out, reference & LOCAL_SYMBOL ? reference : idOf(reference >>> 1) * 2);
  }
  return Uint8Array.from(out);
}

function pushInteger(out: number[], value: number): void {
  let scale = 1;
  while (value / scale >= 128) scale *= 128;
  for (; scale > 1; scale /= 128) out.push((Math.floor(value / scale) % 128) | 0x80);
  out.push(value % 128);
}
