import { encodeOccurrences, type UseForm } from '../storage/occurrence-blobs.js';
import { CHUNK_OCCURRENCES, type DocumentRows, type OccurrenceChunk } from './document-rows.js';

/** Columns count UTF-16 units. */
export type SourceRange = readonly [startLine: number, startCharacter: number, endLine: number, endCharacter: number];

export interface IndexedOccurrence {
  range: SourceRange;
  symbol: string;
  defines: boolean;
  /** How the name is used, for anything but a definition. */
  form: UseForm;
  /** The whole declaration, for a definition. */
  body?: SourceRange;
}

/** Order occurrences by position, definitions first where several share one. */
export const inSourceOrder = (left: IndexedOccurrence, right: IndexedOccurrence): number =>
  left.range[0] - right.range[0] ||
  left.range[1] - right.range[1] ||
  left.range[2] - right.range[2] ||
  left.range[3] - right.range[3] ||
  Number(right.defines) - Number(left.defines) ||
  (left.symbol < right.symbol ? -1 : Number(left.symbol > right.symbol));

const isLocal = (symbol: string) => symbol.startsWith('local ');

/** Gives each name the position at which it was first asked about. */
class Numbering {
  readonly positions = new Map<string, number>();

  of(name: string): number {
    let known = this.positions.get(name);
    if (known === undefined) {
      known = this.positions.size;
      this.positions.set(name, known);
    }
    return known;
  }
}

interface IndexedDocument extends Pick<DocumentRows, 'path' | 'language' | 'imports'> {
  /** The symbol that stands for the file, when its language has one. */
  own: string | null;
  /** Sorted by {@link inSourceOrder}. */
  occurrences: readonly IndexedOccurrence[];
  /** What the file says about each project-wide symbol it declares. */
  declared: ReadonlyMap<string, NonNullable<DocumentRows['declared'][number]>>;
}

export function documentRows({ occurrences, declared, own, ...document }: IndexedDocument): DocumentRows {
  const symbols = new Numbering();
  const locals = new Numbering();
  const bodies: number[] = [];
  const extents = new Map<string, SourceRange>();
  for (const { symbol, body } of occurrences) {
    if (!body || isLocal(symbol)) continue;
    bodies.push(symbols.of(symbol), ...body);
    extents.set(symbol, body);
  }
  const chunks: OccurrenceChunk[] = [];
  for (let start = 0; start < occurrences.length; ) {
    let end = Math.min(occurrences.length, start + CHUNK_OCCURRENCES);
    while (end < occurrences.length && occurrences[end]!.range[0] === occurrences[end - 1]!.range[0]) end += 1;
    const chunk = occurrences.slice(start, end);
    chunks.push({
      startLine: chunk[0]!.range[0],
      endLine: chunk.at(-1)!.range[0],
      occurrences: encodeOccurrences(
        chunk.map(({ symbol, ...occurrence }) => {
          const local = isLocal(symbol);
          return { ...occurrence, local, symbol: (local ? locals : symbols).of(symbol) };
        }),
      ),
      mentions: mentionsIn(chunk, symbols, extents),
    });
    start = end;
  }
  const names = [...symbols.positions.keys()];
  return {
    ...document,
    own: own === null ? null : (symbols.positions.get(own) ?? null),
    symbols: names,
    declared: names.map((symbol) => declared.get(symbol) ?? null),
    bodies: Int32Array.from(bodies),
    chunks,
  };
}

/** What `mentions.role` holds. */
const USED = 0;
const DECLARED = 1;
/** Every use in the chunk is an import, or lies inside the symbol's own declaration. */
const IDLE = 2;

function mentionsIn(
  chunk: readonly IndexedOccurrence[],
  symbols: Numbering,
  extents: ReadonlyMap<string, SourceRange>,
): Int32Array {
  const declared = new Set<number>();
  const used = new Map<number, number>();
  for (const { symbol, defines, form, range } of chunk) {
    if (isLocal(symbol)) continue;
    const position = symbols.of(symbol);
    if (defines) {
      declared.add(position);
      continue;
    }
    const extent = extents.get(symbol);
    const isIdle = form === 'import' || (extent !== undefined && range[0] >= extent[0] && range[2] <= extent[2]);
    if (!isIdle) used.set(position, USED);
    else if (!used.has(position)) used.set(position, IDLE);
  }
  return Int32Array.from([...[...declared].map((symbol) => [symbol, DECLARED]), ...used].flat());
}
