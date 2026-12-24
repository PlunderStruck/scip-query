/**
 * Everything that can go at once: files nothing loads, declarations nothing
 * needs, and what only those needed. It follows the uses from all code that
 * stays, so two functions that only call each other go together.
 */
import { groupBy } from '../../domain/group-by.js';
import type { ScipDatabase } from '../../storage/db.js';
import { pathScope } from '../../storage/scip-documents.js';
import { unusedByReference } from './unused-by-reference.js';
import { type OpenFiles, plain, type ProjectUse, type SourceRange, type UnusedDeclaration } from './unused.js';
import { type Piece, UseGraph } from './use-graph.js';

export interface RemovableFile {
  file: string;
  loc: number;
  /** Removable files and declarations that are the only ones to use it. Empty when nothing does. */
  usedBy: string[];
}

export interface RemovableDeclaration extends UnusedDeclaration {
  usedBy: string[];
}

/** What nothing reads, although making it does something. */
interface UnreadDeclaration extends UnusedDeclaration {
  /** The call or the decorator, such as `register()` or `@Injectable`. */
  runs: string;
}

export interface Removable {
  files: RemovableFile[];
  /** Outside those files. */
  declarations: RemovableDeclaration[];
  /** These stay, with all they need: taking them out would change what the program does. */
  unread: UnreadDeclaration[];
  /** Exports that nothing here uses. They stay because users of a published package may. */
  published: UnusedDeclaration[];
}

/** `scope` limits what it starts from. What only that needed goes with it, wherever it is. */
export function removable(db: ScipDatabase, project: ProjectUse, scope: string | undefined): Removable {
  const pieces: Piece[] = [
    ...project.unusedFiles.map((file) => ({ file })),
    ...project.parts().map((part) => ({
      file: part.file,
      ranges: part.ranges,
      classId: part.classId,
      declaration: part,
      part,
    })),
    ...unusedByReference(db).map((one) => ({ file: one.file, ranges: [wholeLines(one)], declaration: one })),
  ];
  const graph = new UseGraph(db, pieces, project.importersOf, project.overrides);
  const live = graph.neededFromOutside();
  const published = onlyPublished(project, graph, new Set(live));
  const unread = keepIntended(project, graph, live, project.open);

  const inScope = pathScope(db, scope);
  if (scope !== undefined) {
    // Whatever else is unused stays, and with it what that needs.
    const going = new Set<Piece>();
    graph.spread(
      going,
      pieces.filter((piece) => !live.has(piece) && inScope(piece.file)),
    );
    graph.spread(
      live,
      pieces.filter((piece) => !going.has(piece)),
    );
  }
  const gone = pieces.filter((piece) => !live.has(piece));
  return {
    ...goneOf(project, graph, gone, live),
    unread: unread
      .filter(({ file }) => inScope(file))
      .map(({ part }) => ({ ...plain(part!), runs: project.whatRuns(part!) })),
    published: published.flatMap((piece) => (live.has(piece) && inScope(piece.file) ? plain(piece.part!) : [])),
  };
}

const wholeLines = ({ startLine, endLine }: UnusedDeclaration): SourceRange => ({
  startLine,
  startChar: 0,
  endLine: endLine + 1,
  endChar: 0,
});

/** Declarations that would go if published packages had no users. `live` is what other code needs, and grows. */
function onlyPublished(project: ProjectUse, graph: UseGraph, live: Set<Piece>): Piece[] {
  if (project.openAtHome === project.open) return [];
  keepIntended(project, graph, live, project.openAtHome);
  return graph.pieces.filter((piece) => piece.part && !live.has(piece) && !goesAlong(graph, piece, live));
}

/** Whether taking out its class takes a method along. */
function goesAlong(graph: UseGraph, piece: Piece, live: ReadonlySet<Piece>): boolean {
  const whole = graph.wholeOf(piece);
  return whole !== undefined && !live.has(whole) && isInside(piece, whole);
}

/**
 * Declarations without a use can have another reason to be there. A method has one only as long as its class.
 * Gives those whose only reason is what making them does.
 */
function keepIntended(project: ProjectUse, graph: UseGraph, live: Set<Piece>, open: OpenFiles): Piece[] {
  const unused = (): Piece[] => graph.pieces.filter((piece) => piece.part && !live.has(piece));
  graph.spread(
    live,
    unused().filter(({ part }) => project.isOpen(part!, open)),
  );
  const judged = new Set<Piece>();
  const unread: Piece[] = [];
  for (;;) {
    const kept = unused().filter((piece) => {
      const whole = graph.wholeOf(piece);
      if (judged.has(piece) || (whole && !live.has(whole))) return false;
      judged.add(piece);
      return project.staysUnused(piece.part!, whole?.part, open);
    });
    if (kept.length > 0) {
      graph.spread(live, kept);
      continue;
    }
    const running = new Set(unused().filter(({ part }) => part!.runs));
    if (running.size > 0) {
      unread.push(...[...running].filter((piece) => !graph.usersOf(piece).some((user) => running.has(user))));
      graph.spread(live, running);
      continue;
    }
    const methods = unused().filter((piece) => piece.classId !== undefined && live.has(graph.wholeOf(piece)!));
    const called = new Set(project.calledByName(methods.map(({ part }) => part!)));
    if (called.size === 0) return unread;
    graph.spread(
      live,
      methods.filter(({ part }) => called.has(part!)),
    );
  }
}

function goneOf(
  project: ProjectUse,
  graph: UseGraph,
  gone: readonly Piece[],
  live: ReadonlySet<Piece>,
): Omit<Removable, 'unread' | 'published'> {
  const isGone = new Set(gone);
  const partly = new Set(graph.pieces.flatMap((piece) => (isGone.has(piece) ? [] : piece.file)));
  const files: RemovableFile[] = [];
  const add = (file: string, usedBy: string[]): void => {
    files.push({ file, loc: project.describe(file).loc, usedBy });
  };
  for (const { file, declaration } of gone) if (!declaration) add(file, project.importersOf(file));
  const usersOf = (piece: Piece): string[] => {
    const names = graph.usersOf(piece).map(nameOf);
    return [...new Set(names)].filter((name) => name !== nameOf(piece));
  };
  const declarations: RemovableDeclaration[] = [];
  const parts = gone.filter(({ declaration }) => declaration);
  for (const [file, pieces] of groupBy(parts, (piece) => piece.file)) {
    if (partly.has(file) || !pieces.every(({ part }) => part) || project.isMoreThanItsParts(file)) {
      const apart = pieces.filter((piece) => !goesAlong(graph, piece, live));
      declarations.push(...apart.map((piece) => ({ ...plain(piece.declaration!), usedBy: usersOf(piece) })));
    } else {
      const inside = new Set(pieces.map(nameOf));
      add(file, [...new Set(pieces.flatMap(usersOf))].filter((name) => !inside.has(name)).sort());
    }
  }
  return { files, declarations };
}

/** Whether taking out the class takes the method along. `Class.prototype.method = …` stands outside. */
const isInside = ({ ranges = [] }: Piece, { ranges: around = [] }: Piece): boolean =>
  ranges.every((one) => around.some((whole) => contains(whole, one)));

const contains = (whole: SourceRange, one: SourceRange): boolean =>
  (whole.startLine < one.startLine || (whole.startLine === one.startLine && whole.startChar <= one.startChar)) &&
  (whole.endLine > one.endLine || (whole.endLine === one.endLine && whole.endChar >= one.endChar));

const nameOf = ({ file, declaration }: Piece): string => declaration?.name ?? file;
