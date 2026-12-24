/**
 * Everything that can go at once: files nothing loads, declarations nothing
 * needs, and what only those needed. It follows the uses from all code that
 * stays, so two functions that only call each other go together.
 */
import { openPackages } from '../../analysis/package-files.js';
import type { ScipDatabase } from '../../storage/db.js';
import { pathScope } from '../../storage/scip-documents.js';
import { unusedByReference } from './unused-by-reference.js';
import { ProjectUse, type SourceRange, type UnusedDeclaration } from './unused.js';
import { type Piece, UseGraph } from './use-graph.js';

export interface PlannedFile {
  file: string;
  loc: number;
  /** Removed files and declarations that are the only ones to use it. Empty when nothing does. */
  usedBy: string[];
}

export interface PlannedDeclaration extends UnusedDeclaration {
  usedBy: string[];
}

export interface CleanupPlan {
  files: PlannedFile[];
  /** Outside those files, by file and line. */
  declarations: PlannedDeclaration[];
  loc: number;
  /** Published packages that some of it ships in and that have no `exports`, so that others can load it by path. */
  openPackages: string[];
}

/** `scope` limits what the plan starts from. What only that needed goes with it, wherever it is. */
export function cleanupPlan(db: ScipDatabase, { scope }: { scope?: string } = {}): CleanupPlan {
  const project = new ProjectUse(db);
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
  const graph = new UseGraph(db, pieces, project.importersOf);
  const live = graph.neededFromOutside();
  keepIntended(project, graph, live);

  if (scope !== undefined) {
    // Whatever else is unused stays, and with it what that needs.
    const inScope = pathScope(db, scope);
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
  const plan = planOf(
    project,
    graph,
    pieces.filter((piece) => !live.has(piece)),
  );
  const places = [...plan.files, ...plan.declarations].map(({ file }) => file);
  return { ...plan, openPackages: openPackages(db, places) };
}

const wholeLines = ({ startLine, endLine }: UnusedDeclaration): SourceRange => ({
  startLine,
  startChar: 0,
  endLine: endLine + 1,
  endChar: 0,
});

/** Declarations without a use can have another reason to be there. A method has one only as long as its class. */
function keepIntended(project: ProjectUse, graph: UseGraph, live: Set<Piece>): void {
  const unused = (): Piece[] => graph.pieces.filter((piece) => piece.part && !live.has(piece));
  graph.spread(
    live,
    unused().filter(({ part }) => project.isOpen(part!)),
  );
  const judged = new Set<Piece>();
  for (;;) {
    const kept = unused().filter((piece) => {
      const whole = graph.wholeOf(piece);
      if (judged.has(piece) || (whole && !live.has(whole))) return false;
      judged.add(piece);
      return project.staysUnused(piece.part!, whole?.part);
    });
    if (kept.length === 0) return;
    graph.spread(live, kept);
  }
}

function planOf(project: ProjectUse, graph: UseGraph, gone: readonly Piece[]): Omit<CleanupPlan, 'openPackages'> {
  const isGone = new Set(gone);
  const partly = new Set(graph.pieces.flatMap((piece) => (isGone.has(piece) ? [] : piece.file)));
  const files = new Map<string, PlannedFile>();
  const byFile = new Map<string, Piece[]>();
  for (const piece of gone) {
    const { file, declaration } = piece;
    if (declaration) byFile.set(file, [...(byFile.get(file) ?? []), piece]);
    else files.set(file, { file, loc: project.describe(file).loc, usedBy: project.importersOf(file) });
  }
  const usersOf = (piece: Piece): string[] => {
    const names = graph.usersOf(piece).map(nameOf);
    return [...new Set(names)].filter((name) => name !== nameOf(piece));
  };
  const declarations: PlannedDeclaration[] = [];
  for (const [file, pieces] of byFile) {
    if (!partly.has(file) && pieces.every(({ part }) => part) && !project.isMoreThanItsParts(file)) {
      const inside = new Set(pieces.map(nameOf));
      const usedBy = [...new Set(pieces.flatMap(usersOf))].filter((name) => !inside.has(name)).sort();
      files.set(file, { file, loc: project.describe(file).loc, usedBy });
      continue;
    }
    for (const piece of pieces) {
      const whole = graph.wholeOf(piece);
      if (whole && isGone.has(whole)) continue;
      const { startLine, endLine, loc, symbol, symbolId, name, exported } = piece.declaration!;
      declarations.push({ file, startLine, endLine, loc, symbol, symbolId, name, exported, usedBy: usersOf(piece) });
    }
  }
  const plan = {
    files: [...files.values()].sort((left, right) => compare(left.file, right.file)),
    declarations: declarations.sort(
      (left, right) => compare(left.file, right.file) || left.startLine - right.startLine,
    ),
  };
  return { ...plan, loc: [...plan.files, ...plan.declarations].reduce((sum, { loc }) => sum + loc, 0) };
}

const nameOf = ({ file, declaration }: Piece): string => declaration?.name ?? file;
const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
