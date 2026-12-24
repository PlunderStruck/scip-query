import type { ScipDatabase } from './db.js';

/** A line that uses a member of some value whose type nothing tells, as in `it.run()` where `it` can be anything. */
export interface LooseUse {
  file: string;
  /** Zero-based. */
  line: number;
}

/** Each document holds ` name:3,14 other:5 `. */
export function looseUses(db: ScipDatabase, name: string): LooseUse[] {
  const word = ` ${name}:`;
  return db
    .all<{
      file: string;
      loose: string;
    }>('SELECT relative_path AS file, loose FROM documents WHERE instr(loose, ?) ORDER BY relative_path', word)
    .flatMap(({ file, loose }) => {
      const from = loose.indexOf(word) + word.length;
      return loose
        .slice(from, loose.indexOf(' ', from))
        .split(',')
        .map((line) => ({ file, line: Number(line) }));
    });
}

export const looseNames = (db: ScipDatabase): Set<string> =>
  new Set(
    db
      .all<{ loose: string }>('SELECT loose FROM documents WHERE loose IS NOT NULL')
      .flatMap(({ loose }) => [...loose.matchAll(/ ([^ :]+):/g)].map(([, name]) => name!)),
  );
