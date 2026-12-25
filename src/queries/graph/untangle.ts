/** How to end a circle of files: which imports to point elsewhere, which uses to give up, and which code to move. */
import type { ScipDatabase } from '../../storage/db.js';
import type { FileImport } from '../../storage/file-imports.js';
import { arrange } from './arrangement.js';
import { codeUnits, type Detour } from './code-units.js';
import type { UnitEdge } from './joined-units.js';

/** Once all of it is done, no file of the circle needs itself any more, however roundabout. */
export interface WayOut {
  /** Imports to point at the files that declare what they bring. */
  detours: Detour[];
  /** Uses to give up, because code of several files needs itself through them. Moving it would only take the loop along. */
  loops: LoopUse[];
  /** The files between which code has to move, first those that need no other. Each needs only those before it. */
  layers: Layer[];
}

export interface LoopUse {
  from: Spot;
  to: Spot;
}

export interface Spot {
  file: string;
  /** Zero-based. */
  line: number;
  /** Empty for code that runs when the file loads. */
  name: string;
}

export interface Layer {
  /** Null for a new file. */
  file: string | null;
  /** Code to move there. */
  takes: MovedCode[];
}

export interface MovedCode {
  file: string;
  name: string;
  /** Zero-based, both ends included. */
  startLine: number;
  endLine: number;
  /** Static members of a class that do not go along. */
  without?: string[];
}

export function wayOut(db: ScipDatabase, files: readonly string[], imports: readonly FileImport[]): WayOut {
  const code = codeUnits(db, files, imports);
  const { given, layers, detours, membersLeft } = arrange(code, files);
  const namesOf = (unit: number): string[] => code.units[unit]!.parts.map(({ name }) => name);
  const loops = ({ source, target }: UnitEdge): LoopUse[] => {
    const [from, to] = [code.units[source]!, code.units[target]!];
    return code.needs[source]!.get(target)!.map(({ line, part }) => {
      const user = from.parts.find(({ startLine, endLine }) => startLine <= line && line <= endLine);
      return {
        from: { file: files[from.file]!, line, name: user?.name ?? '' },
        to: { file: files[to.file]!, line: part?.startLine ?? 0, name: part?.name ?? '' },
      };
    });
  };
  const moved = (unit: number): MovedCode[] => {
    const { file, parts } = code.units[unit]!;
    const without = membersLeft(unit).flatMap(namesOf);
    return parts.map((part) => ({ file: files[file]!, ...part, ...(without.length > 0 ? { without } : {}) }));
  };
  return {
    detours,
    loops: given.flatMap(loops),
    layers: layers.map(({ file, takes }) => ({
      file: file === null ? null : files[file]!,
      takes: takes.flatMap(moved),
    })),
  };
}
