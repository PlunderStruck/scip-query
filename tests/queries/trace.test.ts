import fc from 'fast-check';
import { expect, test } from 'vitest';
import { trace, traceBetween, type TraceNode } from '../../src/queries/navigation/trace.js';
import { checkPrograms, checkProgramsWith, type IndexedProgram } from '../support/check-programs.js';
import { MAIN, type Unit } from '../support/program.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

/** A call between two places, at the first line that has it: `from > to at line`. */
type Edge = string;
type Way = 'up' | 'down';

/** The code of the main file is a place too, though nothing calls it. */
type Place = Unit | null;

class Calls {
  constructor(private readonly program: IndexedProgram) {}

  /** Where the calls of a place go, or come from, each with its first line. */
  around(place: Place, way: Way): Map<Place, number> {
    const found = new Map<Place, number>();
    for (const { from, to, line } of this.program.calls) {
      const [near, far] = way === 'down' ? [from, to] : [to, from];
      if (near === place && near !== far) found.set(far, Math.min(line, found.get(far) ?? Infinity));
    }
    return found;
  }

  /** How many calls away everything is that a place reaches. */
  distances(start: Place, way: Way): Map<Place, number> {
    const found = new Map([[start, 0]]);
    for (const [place, steps] of found)
      for (const next of this.around(place, way).keys()) if (!found.has(next)) found.set(next, steps + 1);
    return found;
  }

  edge(near: Place, far: Place, line: number): Edge {
    return `${this.name(near)} > ${this.name(far)} at ${line}`;
  }

  name = (place: Place): string => place?.selector ?? MAIN;

  /** The place that a row of a tree stands for. A class is none: nothing in it runs for `new Box()`. */
  placeOf({ symbol, file, name }: TraceNode): Place | undefined {
    if (symbol) return this.program.unitOf(symbol);
    expect([file, name]).toEqual([MAIN, '(module level)']);
    return null;
  }
}

/** Every row of a tree with what it stands under and how deep. */
function* rowsOf(calls: Calls, under: Place, nodes: readonly TraceNode[], depth = 1): Generator<Row> {
  for (const node of nodes) {
    const place = calls.placeOf(node);
    if (place === undefined) {
      expect([node.next, node.omitted]).toEqual([[], 0]);
      continue;
    }
    yield { under, place, node, depth };
    yield* rowsOf(calls, place, node.next, depth + 1);
  }
}

interface Row {
  under: Place;
  place: Place;
  node: TraceNode;
  depth: number;
}

const WAYS = [
  ['up', 'callers'],
  ['down', 'callees'],
] as const;

test('trace shows every call that leads to a place and that it sets off, each once and the nearest first', async () => {
  await checkPrograms((program) => {
    const calls = new Calls(program);
    for (const unit of program.units) {
      const traced = trace(program.db, unit.selector)!;
      expect([traced.file, traced.startLine]).toEqual([
        unit.file,
        unit.kind === 'method' || unit.kind === 'static' ? unit.nameLine : unit.startLine,
      ]);
      expect(traced.tests).toBe(0);
      for (const [way, side] of WAYS) {
        const rows = [...rowsOf(calls, unit, traced[side])];
        const distances = calls.distances(unit, way);
        expect(rows.map(({ under, place, node }) => calls.edge(under, place, node.site.line)).sort()).toEqual(
          [...distances.keys()]
            .flatMap((place) => [...calls.around(place, way)].map(([next, line]) => calls.edge(place, next, line)))
            .sort(),
        );
        for (const { place, node, depth } of rows) {
          expect(node.relationship).toBe('call');
          const further = calls.around(place, way).size;
          const isOpen = node.omitted === 0;
          if (node.next.length > 0) expect(depth).toBe(distances.get(place));
          if (isOpen) expect(node.why).toBeUndefined();
          else expect([node.next, node.why]).toEqual([[], 'elsewhere']);
          expect(node.omitted > 0 && node.omitted < further).toBe(false);
        }
        // Where the calls of a place are left out, they stand elsewhere.
        const open = new Set(rows.filter(({ node }) => node.omitted === 0).map(({ place }) => place));
        expect([...distances.keys()].filter((place) => place !== unit && !open.has(place))).toEqual([]);
      }
    }
  });
});

test('trace follows calls only as far as asked and says where there would be more', async () => {
  await checkProgramsWith(fc.integer({ min: 1, max: 4 }), (program, depth) => {
    const calls = new Calls(program);
    for (const unit of program.units) {
      const all = trace(program.db, unit.selector)!;
      const short = trace(program.db, unit.selector, { depth })!;
      for (const [, side] of WAYS) {
        const kept = [...rowsOf(calls, unit, all[side])].filter((row) => row.depth <= depth);
        const rows = [...rowsOf(calls, unit, short[side])];
        expect(rows.map(({ place }) => place)).toEqual(kept.map(({ place }) => place));
        rows.forEach(({ node }, at) => {
          const whole = kept[at]!.node;
          const isCut = kept[at]!.depth === depth && whole.next.length > 0;
          expect([node.omitted, node.why]).toEqual(isCut ? [whole.next.length, 'room'] : [whole.omitted, whole.why]);
        });
      }
    }
  });
});

test('trace stops at the room it has, and counts what it leaves out', async () => {
  await checkProgramsWith(fc.integer({ min: 0, max: 12 }), (program, room) => {
    const calls = new Calls(program);
    for (const unit of program.units) {
      const traced = trace(program.db, unit.selector, { room })!;
      for (const [way, side] of WAYS) {
        const rows = [...rowsOf(calls, unit, traced[side])];
        // What goes nowhere further takes no room, and the first step always has some.
        const taking = rows.filter(({ place }) => calls.around(place, way).size > 0);
        const first = taking.filter(({ depth }) => depth === 1).length;
        expect(taking.length).toBeLessThanOrEqual(Math.max(room, first));
        for (const { place, node } of rows) {
          const further = calls.around(place, way).size;
          if (node.omitted === 0) expect(node.next.length).toBeGreaterThanOrEqual(further);
          else expect([node.omitted >= further, node.next]).toEqual([true, []]);
        }
      }
    }
  });
});

test('trace between two places finds every shortest way, or the nearest place that leads to both', async () => {
  await checkPrograms((program) => {
    const calls = new Calls(program);
    for (const first of program.units)
      for (const second of program.units) {
        if (first === second) continue;
        const { relation, start, ways } = traceBetween(program.db, first.selector, second.selector)!;
        const [down, up] = [calls.distances(first, 'down'), calls.distances(first, 'up')];
        const above = calls.distances(second, 'up');
        const common = [...up].flatMap(([place, steps]) =>
          place && above.has(place) ? [{ place, steps: steps + above.get(place)! }] : [],
        );
        expect(relation).toBe(
          down.has(second) ? 'leads' : up.has(second) ? 'led' : common.length > 0 ? 'common' : 'none',
        );
        if (relation === 'none') {
          expect([start, ways]).toEqual([null, []]);
          continue;
        }
        const from = program.unitOf(start!.symbol!)!;
        const ends = relation === 'leads' ? [second] : relation === 'led' ? [first] : [first, second];
        if (relation === 'leads') expect(from).toBe(first);
        if (relation === 'led') expect(from).toBe(second);
        if (relation === 'common')
          expect(common.find(({ place }) => place === from)!.steps).toBe(Math.min(...common.map(({ steps }) => steps)));

        const wanted = ends.flatMap((end) => {
          const toEnd = calls.distances(end, 'up');
          const fromStart = calls.distances(from, 'down');
          const length = toEnd.get(from)!;
          const isOnWay = (place: Place, steps: number): boolean =>
            fromStart.get(place) === steps && toEnd.get(place) === length - steps;
          return [...fromStart].flatMap(([place, steps]) =>
            isOnWay(place, steps)
              ? [...calls.around(place, 'down')].flatMap(([next, line]) =>
                  isOnWay(next, steps + 1) ? [calls.edge(place, next, line)] : [],
                )
              : [],
          );
        });
        const found = [...rowsOf(calls, from, ways)].map(({ under, place, node }) =>
          calls.edge(under, place, node.site.line),
        );
        expect(found.sort()).toEqual(wanted.sort());
      }
  });
});

test('whoever calls through an interface leads to every class behind it, also when they are too many to list for each', async () => {
  const shapes = fc.record({
    /** Classes that implement it, the methods of which call nothing. */
    classes: fc.integer({ min: 1, max: 5 }),
    /** Functions that call it on a value of the interface, and on one of the first class. */
    open: fc.integer({ min: 0, max: 45 }),
    sure: fc.integer({ min: 0, max: 3 }),
    /** Interfaces below each other that declare it. */
    bases: fc.integer({ min: 1, max: 3 }),
  });
  await fc.assert(
    fc.asyncProperty(shapes, async ({ classes, open, sure, bases }) => {
      const numbered = (amount: number, text: (at: number) => string): string =>
        Array.from({ length: amount }, (_, at) => text(at)).join('\n');
      const files = {
        'src/sink.ts': `${numbered(
          bases,
          (at) => `export interface Sink${at}${at > 0 ? ` extends Sink${at - 1}` : ''} {\n  write(): void;\n}`,
        )}\n${numbered(classes, (at) => `export class File${at} implements Sink${bases - 1} {\n  write(): void {}\n}`)}\n`,
        'src/users.ts': `import type { File0, Sink${bases - 1} } from './sink.js';\n${numbered(
          open,
          (at) => `export function open${at}(sink: Sink${bases - 1}): void {\n  sink.write();\n}`,
        )}\n${numbered(sure, (at) => `export function sure${at}(file: File0): void {\n  file.write();\n}`)}\n`,
      };
      await withProject(files, async (db) => {
        for (let at = 0; at < classes; at++) {
          const rows = flat(trace(db, `File${at}.write`)!.callers);
          const callers = rows.filter(({ name }) => /^(?:open|sure)/.test(name));
          expect(callers.map(({ name, relationship }) => `${name} ${relationship}`).sort()).toEqual(
            [
              ...Array.from({ length: open }, (_, one) => `open${one}()`),
              ...Array.from({ length: at === 0 ? sure : 0 }, (_, one) => `sure${one}()`),
            ]
              .map((name) => `${name} ${name.startsWith('sure') || open > MANY ? 'call' : 'possible-call'}`)
              .sort(),
          );
          const through = rows.filter((row) => !callers.includes(row));
          expect(through.map(({ name, relationship }) => [name, relationship])).toEqual(
            open > MANY ? [[`Sink${bases - 1}.write()`, 'possible-call']] : [],
          );
          for (const { name } of callers.slice(0, 3))
            expect(traceBetween(db, name.replace('()', ''), `File${at}.write`)!.relation).toBe('leads');
        }
      });
    }),
    { numRuns: RUNS },
  );
});

/** Calls of an interface that are listed for each class. With more, the interface is a step of its own. */
const MANY = 20;

const flat = (nodes: readonly TraceNode[]): TraceNode[] => nodes.flatMap((node) => [node, ...flat(node.next)]);
