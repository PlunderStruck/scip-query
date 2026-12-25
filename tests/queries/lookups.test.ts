import Database from 'better-sqlite3';
import fc from 'fast-check';
import { expect, test, vi } from 'vitest';
import { fileMap } from '../../src/queries/map/file-map.js';
import { code } from '../../src/queries/navigation/code.js';
import { possibleRefs, refs, relatedMembers } from '../../src/queries/navigation/refs.js';
import { trace, traceBetween } from '../../src/queries/navigation/trace.js';
import { openIndexForReading } from '../../src/storage/open-index.js';
import { checkProgramsWith } from '../support/check-programs.js';

/** What SQLite does at one level of a statement, one loop inside the other. */
interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}

/** Tables with few rows, one for each file. */
const SMALL = /^SCAN (?:documents|d)\b/;
/** Lists that the statement was given or made itself. */
const GIVEN = /VIRTUAL TABLE|^SCAN (?:same|\d+-ROW|CONSTANT ROW|\(subquery)/;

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
      return depth > 0 || !(GIVEN.test(loop) || (SMALL.test(loop) && loops.length === 1));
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
      stat.replace(/^\d+/, (rows) => `${Number(rows) * 100_000}`),
      id,
    );
  large.exec('ANALYZE sqlite_schema');
  return large;
}

test('questions about one thing look things up and never read through a whole table', async () => {
  const asked = new Set<string>();
  await checkProgramsWith(fc.nat(), ({ units, files, project }, at) => {
    // One that has not looked up anything yet.
    const db = project.open();
    const all = vi.spyOn(db, 'all');
    const get = vi.spyOn(db, 'get');
    const [unit, other] = [units[at % units.length]!, units[(at * 7 + 1) % units.length]!];
    for (const { selector } of [unit, other]) {
      refs(db, selector);
      possibleRefs(db, selector);
      relatedMembers(db, selector);
      code(db, [selector, `${unit.file}:${unit.nameLine + 1}`]);
      trace(db, selector, { room: at % 40 });
    }
    traceBetween(db, unit.selector, other.selector, { room: at % 40 });
    for (const file of Object.keys(files).slice(0, 2)) fileMap(db, file);
    trace(db, unit.file);
    const index = asIfLarge(project.database);
    try {
      for (const [sql] of [...all.mock.calls, ...get.mock.calls]) {
        if (asked.has(sql)) continue;
        asked.add(sql);
        const nothing = Array.from(sql.matchAll(/\?/g), () => '[]');
        const plan = index.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...nothing) as PlanRow[];
        expect({ sql, slow: slowSteps(plan) }).toEqual({ sql, slow: [] });
      }
    } finally {
      db.close();
      index.close();
    }
  });
  expect(asked.size).toBeGreaterThan(10);
});
