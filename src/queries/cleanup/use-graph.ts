import type { ScipDatabase } from '../../storage/db.js';
import { decodeOccurrences, type OccurrenceSpan } from '../../storage/occurrence-blobs.js';
import type { Part, SourceRange, UnusedDeclaration } from './unused.js';

/** A file or a declaration that a cleanup may take out as a whole. */
export interface Piece {
  file: string;
  /** Not given for a whole file. */
  declaration?: UnusedDeclaration;
  ranges?: readonly SourceRange[];
  /** The class a method belongs to. */
  classId?: number;
  /** Set for declarations that may have a reason to stay without a use. */
  part?: Part;
}

/** Pieces that cover exactly the same text, such as names taken out of one object. */
type Area = SourceRange & { pieces: Piece[] };

/** Which pieces of a project need which others, from every use the index holds. */
export class UseGraph {
  readonly #needs = new Map<Piece, Piece[]>();
  readonly #users = new Map<Piece, Piece[]>();
  readonly #fromOutside = new Set<Piece>();
  readonly #bySymbol = new Map<number, Piece[]>();

  constructor(
    db: ScipDatabase,
    readonly pieces: readonly Piece[],
    importersOf: (file: string) => readonly string[],
    overrides: readonly { member: number; base: number }[],
  ) {
    const files = new Map<string, Piece>();
    for (const piece of pieces)
      if (piece.declaration) this.#bySymbol.set(piece.declaration.symbolId, [piece]);
      else files.set(piece.file, piece);
    for (const [file, target] of files)
      for (const importer of importersOf(file)) if (files.has(importer)) this.#link(files.get(importer)!, target);
    for (const piece of pieces) if (piece.classId !== undefined) this.#link(piece, this.wholeOf(piece)!);
    this.#linkOverrides(overrides);
    this.#addCompanions(db);
    this.#linkUses(db, files);
  }

  /** `override run()` does not compile without a `run` in the base class. */
  #linkOverrides(overrides: readonly { member: number; base: number }[]): void {
    for (const { member, base } of overrides) {
      const user = this.#bySymbol.get(member)?.[0];
      this.#need(user ? [user] : [], base);
    }
  }

  #linkUses(db: ScipDatabase, files: ReadonlyMap<string, Piece>): void {
    const areas = this.#areas();
    const isPiece = (symbol: number | string): boolean => typeof symbol === 'number' && this.#bySymbol.has(symbol);
    for (const { file, chunks } of documents(db)) {
      const whole = files.get(file);
      const inside = new AreaCursor(areas.get(file) ?? []);
      for (const occurrence of chunks.flatMap((chunk) => decodeOccurrences(chunk, isPiece) ?? []))
        if (isNeed(occurrence)) this.#need(whole ? [whole] : inside.at(occurrence), occurrence.symbol as number);
    }
  }

  #areas(): Map<string, Area[]> {
    const areas = new Map<string, Area[]>();
    for (const piece of this.pieces)
      for (const range of piece.ranges ?? [])
        areas.set(piece.file, [...(areas.get(piece.file) ?? []), { ...range, pieces: [piece] }]);
    return areas;
  }

  /** Without a user among the pieces, the code around them needs it. */
  #need(users: readonly Piece[], symbol: number): void {
    for (const target of this.#bySymbol.get(symbol) ?? []) {
      if (users.length === 0) this.#fromOutside.add(target);
      for (const user of users) this.#link(user, target);
    }
  }

  /** Pieces that code outside every piece needs, with all they need in turn. */
  neededFromOutside(): Set<Piece> {
    const needed = new Set<Piece>();
    this.spread(needed, this.#fromOutside);
    return needed;
  }

  /** Adds pieces to a set, with all they need in turn. */
  spread(reached: Set<Piece>, start: Iterable<Piece>): void {
    const waiting = [...start].filter((piece) => !reached.has(piece));
    for (const piece of waiting) reached.add(piece);
    for (let piece = waiting.pop(); piece; piece = waiting.pop())
      for (const target of this.#needs.get(piece) ?? [])
        if (!reached.has(target)) {
          reached.add(target);
          waiting.push(target);
        }
  }

  usersOf(piece: Piece): readonly Piece[] {
    return (this.#users.get(piece) ?? []).filter((user) => user.classId === undefined || this.wholeOf(user) !== piece);
  }

  wholeOf({ classId }: Piece): Piece | undefined {
    return classId === undefined ? undefined : this.#bySymbol.get(classId)?.[0];
  }

  #link(user: Piece, target: Piece): void {
    if (user === target) return;
    const known = this.#needs.get(user);
    // Uses of the same thing often follow each other.
    if (known?.at(-1) === target) return;
    if (known) known.push(target);
    else this.#needs.set(user, [target]);
    const users = this.#users.get(target);
    if (users) users.push(user);
    else this.#users.set(target, [user]);
  }

  /** `new Store()` names the constructor, and an accessor has one name for reading and one for writing. */
  #addCompanions(db: ScipDatabase): void {
    const bySymbolName = new Map(
      [...this.#bySymbol.values()].flat().map((piece) => [piece.declaration!.symbol, piece] as const),
    );
    for (const { id, symbol } of db.all<{ id: number; symbol: string }>(
      "SELECT id, symbol FROM global_symbols WHERE symbol LIKE '%#`<%>%`().'",
    )) {
      const [, owner, kind, name] = /^(.*#)`<(\w+)>([^`]*)`\(\)\.$/.exec(symbol) ?? [];
      const other = kind === 'constructor' ? owner! : `${owner}\`<${kind === 'get' ? 'set' : 'get'}>${name}\`().`;
      const piece = bySymbolName.get(other);
      if (piece) this.#bySymbol.set(id, [...(this.#bySymbol.get(id) ?? []), piece]);
    }
  }
}

/** Uses that need the symbol. An import or export list goes along with what it names. */
const isNeed = ({ form, definition }: OccurrenceSpan): boolean =>
  !definition && form !== 'import' && form !== 'export' && form !== 'qualifier';

function* documents(db: ScipDatabase): Generator<{ file: string; chunks: (Uint8Array | null)[] }> {
  let current: { file: string; chunks: (Uint8Array | null)[] } | undefined;
  const rows = db.each<{ file: string; chunk: Uint8Array | null }>(
    `SELECT d.relative_path AS file, c.occurrences AS chunk
       FROM chunks c JOIN documents d ON d.id = c.document_id ORDER BY c.document_id, c.chunk_index`,
  );
  for (const { file, chunk } of rows) {
    if (current?.file !== file) {
      if (current) yield current;
      current = { file, chunks: [] };
    }
    current.chunks.push(chunk);
  }
  if (current) yield current;
}

/** Finds the innermost area around places that are asked for in order. */
class AreaCursor {
  readonly #areas: Area[] = [];
  readonly #around: Area[] = [];
  #next = 0;

  constructor(areas: Area[]) {
    areas.sort((left, right) => startOrder(left, right) || endOrder(right, left));
    for (const area of areas) {
      const last = this.#areas.at(-1);
      if (last && startOrder(last, area) === 0 && endOrder(last, area) === 0) last.pieces.push(...area.pieces);
      else this.#areas.push(area);
    }
  }

  at(place: OccurrenceSpan): readonly Piece[] {
    for (; this.#next < this.#areas.length && startOrder(this.#areas[this.#next]!, place) <= 0; this.#next++)
      this.#around.push(this.#areas[this.#next]!);
    for (let area = this.#around.at(-1); area; area = this.#around.at(-1)) {
      if (place.startLine < area.endLine || (place.startLine === area.endLine && place.startChar < area.endChar))
        return area.pieces;
      this.#around.pop();
    }
    return [];
  }
}

type Start = Pick<SourceRange, 'startLine' | 'startChar'>;
const startOrder = (left: Start, right: Start): number =>
  left.startLine - right.startLine || left.startChar - right.startChar;
const endOrder = (left: SourceRange, right: SourceRange): number =>
  left.endLine - right.endLine || left.endChar - right.endChar;
