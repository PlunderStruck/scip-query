import { expect, test } from 'vitest';
import { affected } from '../../src/queries/graph/affected.js';
import { callGraph } from '../../src/queries/navigation/call-graph.js';
import { refs } from '../../src/queries/navigation/refs.js';
import { checkPrograms } from '../support/check-programs.js';
import { type Call, MAIN, type Unit } from '../support/program.js';

/** Calls between two units become one row, at the first of their lines. */
function firstLines(calls: readonly Call[], other: (call: Call) => Unit | null): string[] {
  const lines = new Map<string, number>();
  for (const call of calls) {
    const name = other(call)?.selector ?? call.file;
    lines.set(name, Math.min(call.line, lines.get(name) ?? Infinity));
  }
  return [...lines].map(([name, line]) => `${name} at ${line}`).sort();
}

test('call-graph finds every call and nothing else', async () => {
  await checkPrograms(({ db, units, calls, unitOf }) => {
    for (const unit of units) {
      const graph = callGraph(db, unit.selector)!;
      const others = calls.filter(({ from, to }) => from !== to);
      const callers = graph.callers.map(
        ({ symbol, file, site }) => `${unitOf(symbol)?.selector ?? file} at ${site.line}`,
      );
      expect(callers.sort()).toEqual(
        firstLines(
          others.filter(({ to }) => to === unit),
          ({ from }) => from,
        ),
      );
      // `new Box().load()` also calls the constructor of the class, which is no unit.
      const callees = graph.callees.flatMap(({ symbol, site }) =>
        unitOf(symbol) ? [`${unitOf(symbol)!.selector} at ${site.line}`] : [],
      );
      expect(callees.sort()).toEqual(
        firstLines(
          others.filter(({ from }) => from === unit),
          ({ to }) => to,
        ),
      );
    }
  });
});

test('affected follows callers of callers, each at its shortest distance', async () => {
  await checkPrograms(({ db, units, calls, unitOf }) => {
    for (const unit of units) {
      const depths = new Map<Unit | null, number>([[unit, 0]]);
      for (const [at, depth] of depths)
        for (const { from, to } of calls) if (to === at && !depths.has(from)) depths.set(from, depth + 1);
      depths.delete(unit);
      const { rows } = affected(db, unit.selector, { maxDepth: units.length });
      const found = rows.flatMap(({ symbol, file, depth }) => {
        if (symbol === file) return [`${file} at ${depth}`];
        return unitOf(symbol) ? [`${unitOf(symbol)!.selector} at ${depth}`] : [];
      });
      expect(found.sort()).toEqual([...depths].map(([user, depth]) => `${user?.selector ?? MAIN} at ${depth}`).sort());
    }
  });
});

test('refs lists the line of every use', async () => {
  await checkPrograms(({ db, units, calls }) => {
    for (const unit of units) {
      const lines = calls.filter(({ to }) => to === unit).map(({ file, line }) => `${file}:${line}`);
      const used = refs(db, unit.selector).filter(({ use }) => use === 'call');
      expect(used.map(({ relativePath, line }) => `${relativePath}:${line}`).sort()).toEqual(
        [...new Set(lines)].sort(),
      );
    }
  });
});
