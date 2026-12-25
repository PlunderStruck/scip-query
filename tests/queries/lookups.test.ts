import Database from 'better-sqlite3';
import fc from 'fast-check';
import { expect, test, vi } from 'vitest';
import { fileMap } from '../../src/queries/map/file-map.js';
import { code } from '../../src/queries/navigation/code.js';
import { possibleRefs, refs, relatedMembers, unnamedRefs } from '../../src/queries/navigation/refs.js';
import { trace, traceBetween } from '../../src/queries/navigation/trace.js';
import { openIndexForReading } from '../../src/storage/open-index.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { checkProgramsWith } from '../support/check-programs.js';
import { loadedFiles } from '../support/loaded-files.js';
import { withProject, type TestProject } from '../support/project.js';

/** What SQLite does at one level of a statement, one loop inside the other. */
interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}

/** Tables with few rows, one for each file. */
const SMALL = /^SCAN (?:documents|d|project_files)\b/;
/** The texts of calls. A selector can be one of them, or what asks for the path that it answers, and those are not sorted. */
const TEXTS = /^SCAN (?:k|keyed_calls)\b/;
/** Lists that the statement was given or made itself. */
const GIVEN = /VIRTUAL TABLE|^SCAN (?:same|given|\d+-ROW|CONSTANT ROW|\(subquery)/;

/**
 * Steps of a plan that read a whole table, or a whole list once for each row of something else. A small table may be
 * read, but not to look something up for each of its rows.
 */
function slowSteps(plan: readonly PlanRow[]): string[] {
  const levels = new Map<number, string[]>();
  for (const { parent, detail } of plan) {
    if (/^(?:SCAN|SEARCH)/.test(detail)) levels.set(parent, [...(levels.get(parent) ?? []), detail]);
  }
  return [...levels.values()].flatMap((loops) =>
    loops.filter((loop, depth) => {
      if (!loop.startsWith('SCAN')) return false;
      return depth > 0 || !(GIVEN.test(loop) || TEXTS.test(loop) || (SMALL.test(loop) && loops.length === 1));
    }),
  );
}

/** An index with the same tables, which SQLite takes for one of a project a hundred thousand times as large. */
function asIfLarge(path: string): Database.Database {
  const index = openIndexForReading(path);
  const pages = index.serialize();
  index.close();
  // Without a file there is no write-ahead log, which these two bytes would ask for.
  const large = new Database(pages.fill(1, 18, 20));
  const counts = large.prepare('SELECT rowid AS id, stat FROM sqlite_stat1').all() as { id: number; stat: string }[];
  const update = large.prepare('UPDATE sqlite_stat1 SET stat = ? WHERE rowid = ?');
  for (const { id, stat } of counts)
    update.run(
      stat.replace(/^\d+/, (rows) => `${Math.max(1, Number(rows)) * 100_000}`),
      id,
    );
  large.exec('ANALYZE sqlite_schema');
  return large;
}

/** The statements that some questions need, each with the steps that read through a whole table. */
function slowStatements(project: TestProject, ask: (db: ScipDatabase) => void): Map<string, string[]> {
  // One that has not looked up anything yet.
  const db = project.open();
  const asked = [vi.spyOn(db, 'all'), vi.spyOn(db, 'get')];
  const index = asIfLarge(project.database);
  try {
    ask(db);
    const statements = new Set(asked.flatMap(({ mock }) => mock.calls.map(([sql]) => sql)));
    return new Map(
      [...statements].map((sql) => {
        const nothing = Array.from(sql.matchAll(/\?/g), () => '[]');
        return [sql, slowSteps(index.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...nothing) as PlanRow[])];
      }),
    );
  } finally {
    db.close();
    index.close();
  }
}

test('questions about one thing look things up and never read through a whole table', async () => {
  const asked = new Set<string>();
  await checkProgramsWith(fc.nat(), ({ units, files, project }, at) => {
    const [unit, other] = [units[at % units.length]!, units[(at * 7 + 1) % units.length]!];
    const statements = slowStatements(project, (db) => {
      for (const { selector } of [unit, other]) {
        refs(db, selector);
        unnamedRefs(db, selector);
        possibleRefs(db, selector);
        relatedMembers(db, selector);
        code(db, [selector, `${unit.file}:${unit.nameLine + 1}`]);
        trace(db, selector, { room: at % 40 });
      }
      traceBetween(db, unit.selector, other.selector, { room: at % 40 });
      for (const file of Object.keys(files).slice(0, 2)) fileMap(db, file);
      trace(db, unit.file);
    });
    for (const [sql, slow] of statements) {
      asked.add(sql);
      expect({ sql, slow }).toEqual({ sql, slow: [] });
    }
  });
  expect(asked.size).toBeGreaterThan(10);
});

test('so do questions about files that others load', async () => {
  await fc.assert(
    fc.asyncProperty(loadedFiles, ({ files, loaders, taken }) =>
      withProject(files, (_, project) => {
        const statements = slowStatements(project, (db) => {
          for (const { selector } of [...loaders, ...taken]) trace(db, selector);
          for (const { selector } of taken) unnamedRefs(db, selector);
          for (const { target } of loaders) fileMap(db, target);
        });
        for (const [sql, slow] of statements) expect({ sql, slow }).toEqual({ sql, slow: [] });
      }),
    ),
  );
});
