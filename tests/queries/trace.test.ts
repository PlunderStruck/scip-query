import fc from 'fast-check';
import { expect, test } from 'vitest';
import { trace, traceBetween, type TraceNode } from '../../src/queries/navigation/trace.js';
import type { ScipDatabase } from '../../src/storage/db.js';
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

  /** How many calls away everything is that a place reaches, without going on from the end. */
  distances(start: Place, way: Way, end?: Place): Map<Place, number> {
    const found = new Map([[start, 0]]);
    for (const [place, steps] of found) {
      if (place === end) continue;
      for (const next of this.around(place, way).keys()) if (!found.has(next)) found.set(next, steps + 1);
    }
    return found;
  }

  edge(near: Place, far: Place, line: number): Edge {
    return `${this.name(near)} > ${this.name(far)} at ${line}`;
  }

  name = (place: Place): string => place?.selector ?? MAIN;

  /** The place that a row of a tree stands for. A class is none: nothing in it runs for `new Box()`. Nor is a file that is loaded. */
  placeOf({ symbol, file, name }: TraceNode): Place | undefined {
    if (name === file) return undefined;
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

test('trace between two places finds every way, or the shortest there is room for, or the nearest place that leads to both', async () => {
  await checkProgramsWith(fc.integer({ min: 1, max: 12 }), (program, room) => {
    const calls = new Calls(program);
    /** The steps of all ways from one place to another, with the length of the shortest way that takes each. */
    const steps = (from: Unit, to: Unit): Map<Edge, number> => {
      const [there, onward] = [calls.distances(from, 'down', to), calls.distances(to, 'up', from)];
      return new Map(
        [...there].flatMap(([place, before]) =>
          place === to
            ? []
            : [...calls.around(place, 'down')].flatMap(([next, line]) =>
                onward.has(next) && next !== from
                  ? [[calls.edge(place, next, line), before + 1 + onward.get(next)!] as const]
                  : [],
              ),
        ),
      );
    };
    for (const first of program.units)
      for (const second of program.units) {
        if (first === second) continue;
        const { relation, start, ways, complete } = traceBetween(program.db, first.selector, second.selector)!;
        const [down, up] = [calls.distances(first, 'down'), calls.distances(first, 'up')];
        const above = calls.distances(second, 'up');
        const common = [...up].flatMap(([place, far]) =>
          place && above.has(place) ? [{ place, far: far + above.get(place)! }] : [],
        );
        expect(relation).toBe(
          down.has(second) ? 'leads' : up.has(second) ? 'led' : common.length > 0 ? 'common' : 'none',
        );
        expect(complete).toBe(relation !== 'common');
        if (relation === 'none') {
          expect([start, ways]).toEqual([null, []]);
          continue;
        }
        const from = program.unitOf(start!.symbol!)!;
        const edges = (nodes: readonly TraceNode[]): Edge[] =>
          [...rowsOf(calls, from, nodes)]
            .map(({ under, place, node }) => calls.edge(under, place, node.site.line))
            .sort();
        if (relation === 'common') {
          expect(common.find(({ place }) => place === from)!.far).toBe(Math.min(...common.map(({ far }) => far)));
          const shortest = [first, second].flatMap((end) => {
            const all = steps(from, end);
            return [...all].flatMap(([edge, length]) => (length === Math.min(...all.values()) ? [edge] : []));
          });
          expect(edges(ways)).toEqual(shortest.sort());
          continue;
        }
        const [begin, end] = relation === 'leads' ? [first, second] : [second, first];
        expect(from).toBe(begin);
        const all = steps(begin, end);
        expect(edges(ways)).toEqual([...all.keys()].sort());

        const some = traceBetween(program.db, first.selector, second.selector, { room })!;
        expect([some.relation, some.isNear]).toEqual([relation, false]);
        const shown = edges(some.ways);
        const shortest = Math.min(...all.values());
        const lengths = shown.map((edge) => all.get(edge)!);
        expect(lengths.filter((length) => length === shortest).length).toBeGreaterThanOrEqual(shortest);
        expect(Math.max(...lengths)).toBeLessThanOrEqual(2 * shortest);
        expect(shown.length).toBeLessThanOrEqual(Math.max(room, shortest));
        // So little leads there that it knows of ways it does not show.
        if (program.units.length < 25 * room) expect(some.complete).toBe(shown.length === all.size);
        if (some.complete) expect(shown).toEqual(edges(ways));
        // It ends nowhere but at the end, unless the rest stands elsewhere.
        for (const { place, node } of rowsOf(calls, from, some.ways))
          expect(node.next.length + node.omitted > 0).toBe(place !== end);
      }
  });
});

test('trace from a place to a file names what the ways end at in it', async () => {
  await checkPrograms((program) => {
    const calls = new Calls(program);
    const isIn = (place: Place, file: string): boolean => (place?.file ?? MAIN) === file;
    for (const first of program.units)
      for (const file of new Set(program.units.map((unit) => unit.file))) {
        if (isIn(first, file)) continue;
        /** What is reached one call after the other, without going on from the file or coming back to the start. */
        const reached = (from: readonly Place[], way: Way, isEnd: (place: Place) => boolean): Set<Place> => {
          const found = new Set(from);
          for (const place of found)
            if (!isEnd(place)) for (const next of calls.around(place, way).keys()) if (next !== first) found.add(next);
          return found;
        };
        const there = reached([first], 'down', (place) => isIn(place, file));
        const inFile = program.units.filter((unit) => isIn(unit, file));
        // Whatever is called from within the file is not on a way to it.
        const leading = reached(
          inFile.flatMap((unit) => [...calls.around(unit, 'up').keys()].filter((user) => !isIn(user, file))),
          'up',
          (place) => place === first || isIn(place, file),
        );
        const isOnWay = (place: Place): boolean => isIn(place, file) || leading.has(place);
        const { relation, ways } = traceBetween(program.db, first.selector, file)!;
        const edges = [...there].flatMap((place) =>
          isIn(place, file)
            ? []
            : [...calls.around(place, 'down')].flatMap(([next, line]) =>
                next !== first && isOnWay(next) ? [calls.edge(place, next, line)] : [],
              ),
        );
        if (edges.length > 0) expect(relation).toBe('leads');
        if (relation !== 'leads') continue;
        // The others make something of a class in the file, which runs nothing there.
        const rows = [...rowsOf(calls, first, ways)].filter(({ place }) => isOnWay(place));
        expect(rows.map(({ under, place, node }) => calls.edge(under, place, node.site.line)).sort()).toEqual(
          edges.sort(),
        );
      }
  });
});

test('whoever calls through an interface leads to every class behind it, also when they are too many to list for each', async () => {
  const shapes = fc.record({
    /** Classes that implement it, the methods of which call nothing. */
    classes: fc.oneof(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 9, max: 14 })),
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
        )}\n${open > 0 ? `export function start(sink: Sink${bases - 1}): void {\n  open0(sink);\n}` : ''}\n${numbered(sure, (at) => `export function sure${at}(file: File0): void {\n  file.write();\n}`)}\n`,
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
          const through = rows.filter((row) => !callers.includes(row) && row.name !== 'start()');
          expect(through.map(({ name, relationship }) => [name, relationship])).toEqual(
            open > MANY ? [[`Sink${bases - 1}.write()`, 'base']] : [],
          );
          const target = `File${at}.write()`;
          for (const { name } of callers.slice(0, 3)) expect(wayTo(db, name, target)).toEqual(['leads', target]);
          if (open > 0) expect(wayTo(db, 'start', target)).toEqual(['leads', `open0() > ${target}`]);
          for (let base = 0; base < bases; base++)
            expect(wayTo(db, `Sink${base}.write`, target)).toEqual(['leads', target]);
        }
      });
    }),
    { numRuns: RUNS },
  );
});

test('a way that goes through a member of many classes only counts when there is no other', async () => {
  const shapes = fc.record({
    /** Classes that declare the member, on both sides of what is too many. */
    classes: fc.integer({ min: 1, max: 16 }),
    /** Interfaces below each other, the last of which the classes implement. */
    bases: fc.integer({ min: 1, max: 3 }),
    /** Functions on a way of plain calls, or none. */
    plain: fc.option(fc.integer({ min: 3, max: 6 }), { nil: 0 }),
  });
  await fc.assert(
    fc.asyncProperty(shapes, async ({ classes, bases, plain }) => {
      const last = `Sink${bases - 1}`;
      const lines = [
        ...Array.from(
          { length: bases },
          (_, at) => `interface Sink${at}${at > 0 ? ` extends Sink${at - 1}` : ''} { write(): void }`,
        ),
        ...Array.from(
          { length: classes },
          (_, at) => `export class File${at} implements ${last} { write() { ${at === 0 ? 'end();' : ''} } }`,
        ),
        'export function end() {}',
        `export function put(sink: Sink0) { sink.write(); }`,
        `export function begin(sink: Sink0) { put(sink); ${plain > 0 ? 'step1();' : ''} }`,
        ...Array.from(
          { length: plain },
          (_, at) => `function step${at + 1}() { ${at + 1 < plain ? `step${at + 2}` : 'end'}(); }`,
        ),
      ];
      await withProject({ 'src/main.ts': `${lines.join('\n')}\n` }, (db) => {
        const open = 'put() > File0.write() > end()';
        const sure = [...Array.from({ length: plain }, (_, at) => `step${at + 1}()`), 'end()'].join(' > ');
        // The other interfaces declare it again as well.
        const isMany = bases - 1 + classes > 10;
        const both = [open, ...(plain > 0 ? [sure] : [])].join(', ');
        expect(wayTo(db, 'begin', 'end')).toEqual(['leads', isMany && plain > 0 ? sure : both]);
      });
    }),
    { numRuns: RUNS },
  );
});

test('however many call an interface and stand behind it, the shortest ways through it are found', async () => {
  const shapes = fc.record({
    classes: fc.integer({ min: 1, max: 14 }),
    /** With more than twenty, the interface is a step of its own. */
    callers: fc.constantFrom(1, 2, 3, 4, 21, 25),
    room: fc.integer({ min: 2, max: 500 }),
  });
  await fc.assert(
    fc.asyncProperty(shapes, async ({ classes, callers, room }) => {
      const numbered = (count: number, line: (at: number) => string): string[] =>
        Array.from({ length: count }, (_, at) => line(at));
      const lines = [
        'interface Sink { write(): void }',
        ...numbered(classes, (at) => `export class File${at} implements Sink { write() { end(); } }`),
        'export function end() {}',
        ...numbered(callers, (at) => `function put${at}(sink: Sink) { sink.write(); }`),
        `export function begin(sink: Sink) { ${numbered(callers, (at) => `put${at}(sink);`).join(' ')} }`,
      ];
      await withProject({ 'src/main.ts': `${lines.join('\n')}\n` }, (db) => {
        const all = callers + callers * classes + classes;
        const whole = traceBetween(db, 'begin', 'end')!;
        expect([whole.relation, whole.complete, sizeOf(whole.ways)]).toEqual(['leads', true, all]);
        const { relation, complete, ways } = traceBetween(db, 'begin', 'end', { room })!;
        const size = sizeOf(ways);
        expect([relation, complete]).toEqual(['leads', size === all]);
        // What stands elsewhere has a row there with what comes next.
        for (const ends of endsOf(ways)) expect(ends).toBe('end()');
        if (classes <= 10 && room >= all) expect(size).toBe(all);
        expect(size).toBeGreaterThanOrEqual(3);
        expect(size).toBeLessThanOrEqual(Math.max(room, 3));
      });
    }),
    { numRuns: RUNS },
  );
});

test('a trace between two places says when so much leads there that it only looked at what is near', async () => {
  const shapes = fc.record({
    crowd: fc.integer({ min: 0, max: 400 }),
    steps: fc.integer({ min: 1, max: 9 }),
    room: fc.integer({ min: 1, max: 3 }),
    isMain: fc.boolean(),
  });
  await fc.assert(
    fc.asyncProperty(shapes, async ({ crowd, steps, room, isMain }) => {
      const names = [...Array.from({ length: steps }, (_, at) => `step${at}`), 'end'];
      const files = {
        'src/end.ts': 'export function end() {}\n',
        'src/crowd.ts': `import { end } from './end.js';\n${Array.from({ length: crowd }, (_, at) => `export function user${at}() { end(); }\n`).join('')}`,
        'src/steps.ts': `import { end } from './end.js';\n${names
          .slice(0, -1)
          .map((name, at) => `export function ${name}() { ${names[at + 1]}(); }\n`)
          .join('')}`,
        'src/main.ts': isMain
          ? "import { end } from './end.js';\nimport { step0 } from './steps.js';\nexport function main() { step0(); end(); }\n"
          : '',
      };
      await withProject(files, (db) => {
        const whole = traceBetween(db, 'step0', 'end')!;
        expect([whole.relation, whole.isNear, whole.complete]).toEqual(['leads', false, true]);
        // The end, all that calls it, and all of the way but where it begins.
        const looked = 1 + crowd + (steps - 1) + Number(isMain);
        const isFound = steps <= 4 || looked <= room * 125;
        const near = traceBetween(db, 'step0', 'end', { room })!;
        const { relation, isNear, complete, start } = near;
        if (isFound) expect([relation, isNear]).toEqual(['leads', false]);
        else
          expect([relation, isNear, complete, start?.name]).toEqual([
            ...(isMain ? ['common', true, false, 'main()'] : ['none', true, false, undefined]),
          ]);
      });
    }),
    { numRuns: RUNS },
  );
});

test('super runs the method above and nothing else, and any other call may run what a class below declares', async () => {
  const classes = fc.array(
    fc.record({
      /** Which of the classes before it is above it. */
      above: fc.nat(99),
      declares: fc.boolean(),
      body: fc.constantFrom('', 'super', 'this'),
    }),
    { minLength: 2, maxLength: 7 },
  );
  await fc.assert(
    fc.asyncProperty(classes, async (shapes) => {
      const all = shapes.map(({ above, declares, body }, at) => ({
        name: `C${at}`,
        above: at === 0 ? null : above % at,
        declares: declares || at === 0,
        body: at === 0 && body === 'super' ? '' : body,
      }));
      const isBelow = (one: number, other: number): boolean => {
        const { above } = all[one]!;
        return above !== null && (above === other || isBelow(above, other));
      };
      /** The class whose `run` an instance of a class has. */
      const ownerOf = (at: number): number => (all[at]!.declares ? at : ownerOf(all[at]!.above!));
      const lines = all.map(({ name, above, declares, body }, at) => {
        const call = { '': '', super: 'super.run();', this: `this.go${at}();` }[body];
        const run = declares ? `run() { ${call} }` : '';
        return `export class ${name}${above === null ? '' : ` extends C${above}`} { ${run} go${at}() { this.run(); } }`;
      });
      await withProject({ 'src/main.ts': `${lines.join('\n')}\n` }, (db) => {
        for (const [at, { above, declares, body }] of all.entries()) {
          const possible = all.flatMap((one, other) =>
            one.declares && isBelow(other, ownerOf(at)) ? [`C${other}.run()`] : [],
          );
          const goes = trace(db, `C${at}.go${at}`)!.callees.map(({ name }) => name);
          // With more than three, only what the call names is a step.
          expect(goes.sort()).toEqual([...(possible.length > 3 ? [] : possible), `C${ownerOf(at)}.run()`].sort());
          if (!declares) continue;
          const { callees, callers } = trace(db, `C${at}.run`)!;
          if (body === 'super')
            expect(callees.map(({ name, relationship }) => [name, relationship])).toEqual([
              [`C${ownerOf(above!)}.run()`, 'call'],
            ]);
          const users = all.flatMap((one, other) => [
            ...(ownerOf(other) === at || isBelow(at, ownerOf(other)) ? [`C${other}.go${other}()`] : []),
            ...(one.declares && one.body === 'super' && ownerOf(one.above!) === at ? [`C${other}.run()`] : []),
          ]);
          expect(callers.map(({ name }) => name).sort()).toEqual(users.sort());
          for (const [other, one] of all.entries())
            if (one.declares && one.body === 'super' && other !== at) {
              const { relation } = traceBetween(db, `C${other}.run`, `C${at}.run`, { room: 40 })!;
              /** Whoever calls the first may run one below it. Then `super` leads on, or whatever `this` may run. */
              const reached = new Set(all.flatMap((_, next) => (next === other || isBelow(next, other) ? [next] : [])));
              for (const now of reached) {
                if (all[now]!.body === 'super') reached.add(ownerOf(all[now]!.above!));
                if (all[now]!.body === 'this')
                  for (const [next, { declares: isThere }] of all.entries())
                    if (isThere && (next === ownerOf(now) || isBelow(next, ownerOf(now)))) reached.add(next);
              }
              if (reached.has(at)) expect(relation).toBe('leads');
              else expect(relation).not.toBe('leads');
            }
        }
      });
    }),
    { numRuns: RUNS },
  );
});

test('a class that calls super leads to no other class, however many call the method above', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 40 }), fc.constantFrom('', 'before', 'after'), async (crowd, other) => {
      // The same function may also call it on something else.
      const calls = { '': '', before: 'any.run(); super.run();', after: 'super.run(); any.run();' }[other];
      const lines = [
        'class Base { run(any?: Base) {} }',
        `export class First extends Base { run(any: Base) { ${calls || 'super.run();'} } }`,
        'export class Second extends Base { run() {} }',
        'export function begin(one: First) { one.run(one); }',
        ...Array.from({ length: crowd }, (_, at) => `export function user${at}(any: Base) { any.run(); }`),
      ];
      await withProject({ 'src/main.ts': `${lines.join('\n')}\n` }, (db) => {
        const users = Array.from({ length: crowd }, (_, at) => `user${at}()`);
        // With more than twenty calls, the method above is a step on the way to all that stand for it.
        const above = (target: string) => new Set(namesIn(trace(db, target)!.callers));
        const through = crowd + (other ? 1 : 0) > 20 ? ['Base.run()'] : [];
        const first = ['First.run()', 'begin()'];
        expect(above('Second.run')).toEqual(new Set([...users, ...through, ...(other ? first : [])]));
        // Whoever calls the method above may also run the first class, and so come back to it.
        expect(above('Base.run')).toEqual(new Set([...users, ...first, ...through]));
        expect(wayTo(db, 'begin', 'Second.run')).toEqual(
          other ? ['leads', 'First.run() > Second.run()'] : ['none', ''],
        );
        expect(wayTo(db, 'begin', 'Base.run')).toEqual(['leads', 'First.run() > Base.run()']);
        const [relation, ways] = wayTo(db, 'user0', 'Second.run');
        expect([relation, ways.split(', ').sort()]).toEqual([
          'leads',
          [...(other ? ['First.run() > Second.run()'] : []), 'Second.run()'],
        ]);
      });
    }),
    { numRuns: RUNS },
  );
});

test('ways lead through tests only from a test', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.boolean(), { minLength: 2, maxLength: 7 }), async (inTests) => {
      const fileOf = (at: number): string => (inTests[at] ? `tests/step${at}.test` : `src/step${at}`);
      const files = inTests.map((_, at) => {
        const isLast = at === inTests.length - 1;
        const loaded = isLast ? '' : `import { step${at + 1} } from '../${fileOf(at + 1)}.js';\n`;
        return [`${fileOf(at)}.ts`, `${loaded}export function step${at}() { ${isLast ? '' : `step${at + 1}();`} }\n`];
      });
      await withProject(Object.fromEntries(files), (db) => {
        const steps = inTests.map((_, at) => `step${at}()`);
        const isOnlyTested = inTests.some((isTest, at) => isTest && inTests[at + 1] === false);
        const isLed = inTests[0] || !isOnlyTested;
        const [first, last] = [steps[0]!, steps.at(-1)!];
        expect(wayTo(db, first, last)).toEqual(isLed ? ['leads', steps.slice(1).join(' > ')] : ['none', '']);
      });
    }),
    { numRuns: RUNS },
  );
});

test('a trace that says it shows all the ways does, however much else leads there', async () => {
  const shapes = fc.record({
    crowd: fc.integer({ min: 0, max: 120 }),
    steps: fc.integer({ min: 1, max: 9 }),
    room: fc.integer({ min: 1, max: 12 }),
  });
  await fc.assert(
    fc.asyncProperty(shapes, async ({ crowd, steps, room }) => {
      const lines = [
        'function end() {}',
        ...Array.from({ length: crowd }, (_, at) => `export function user${at}() { end(); }`),
        ...Array.from(
          { length: steps },
          (_, at) => `function step${at}() { ${at + 1 < steps ? `step${at + 1}` : 'end'}(); }`,
        ),
        'export function begin() { end(); step0(); }',
      ];
      await withProject({ 'src/main.ts': `${lines.join('\n')}\n` }, (db) => {
        const { relation, complete, ways } = traceBetween(db, 'begin', 'end', { room })!;
        const all = 1 + steps + 1;
        expect([relation, namesIn(ways)[0]]).toEqual(['leads', 'end()']);
        if (complete) expect(sizeOf(ways)).toBe(all);
        // So little leads there that it looks at everything.
        if (crowd + steps + 2 <= 25 * room) expect(complete).toBe(sizeOf(ways) === all);
      });
    }),
    { numRuns: RUNS },
  );
});

test('a trace the other way around says when it only looked for the asked one nearby', async () => {
  const shapes = fc.record({
    crowd: fc.integer({ min: 1, max: 300 }),
    deep: fc.integer({ min: 0, max: 5 }),
    room: fc.integer({ min: 1, max: 2 }),
  });
  await fc.assert(
    fc.asyncProperty(shapes, async ({ crowd, deep, room }) => {
      const lines = [
        'function end() {}',
        'function begin() { end(); }',
        ...Array.from({ length: crowd }, (_, at) => `export function user${at}() { begin(); }`),
        ...Array.from(
          { length: deep },
          (_, at) => `export function deep${at}() { ${at > 0 ? `deep${at - 1}` : 'user0'}(); }`,
        ),
      ];
      await withProject({ 'src/main.ts': `${lines.join('\n')}\n` }, (db) => {
        // Four steps up from `begin` are always looked at, and more as long as that is not too much.
        const isMore = deep >= 3 && 1 + crowd + deep > room * 125;
        const { relation, isNear, start } = traceBetween(db, 'end', 'begin', { room })!;
        expect([relation, isNear, start?.name]).toEqual(['led', isMore, 'begin()']);
      });
    }),
    { numRuns: RUNS },
  );
});

test('a method leads to its own class when it makes or uses one', async () => {
  const BODIES = { 'return new Box();': true, 'return Box.make();': false, 'return 1;': false };
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...Object.keys(BODIES)), fc.boolean(), async (body, isStatic) => {
      const text = `export class Box { ${isStatic ? 'static ' : ''}ask() { ${body} } static make() { return new Box(); } }\n`;
      await withProject({ 'src/main.ts': text }, (db) => {
        const leads = body !== 'return 1;';
        expect(traceBetween(db, 'Box.ask', 'Box')!.relation).toBe(leads ? 'leads' : 'none');
        expect(traceBetween(db, 'Box.make', 'Box')!.relation).toBe('leads');
      });
    }),
    { numRuns: Math.ceil(RUNS / 6) },
  );
});

const namesIn = (nodes: readonly TraceNode[]): string[] => nodes.flatMap(({ name, next }) => [name, ...namesIn(next)]);

const sizeOf = (nodes: readonly TraceNode[]): number => nodes.reduce((sum, { next }) => sum + 1 + sizeOf(next), 0);
/** Where the ways of a tree end, but for those that go on elsewhere in it. */
const endsOf = (nodes: readonly TraceNode[]): string[] =>
  nodes.flatMap(({ name, next, omitted }) => (next.length > 0 ? endsOf(next) : omitted > 0 ? [] : [name]));

/** How one leads to the other, and by which steps: `a() > b()`, with a comma between ways. */
function wayTo(db: ScipDatabase, from: string, to: string): [relation: string, ways: string] {
  const { relation, ways } = traceBetween(db, from, to)!;
  const said = (nodes: readonly TraceNode[]): string =>
    nodes.map(({ name, next }) => (next.length > 0 ? `${name} > ${said(next)}` : name)).join(', ');
  return [relation, said(ways)];
}

/** Calls of an interface that are listed for each class. With more, the interface is a step of its own. */
const MANY = 20;

const flat = (nodes: readonly TraceNode[]): TraceNode[] => nodes.flatMap((node) => [node, ...flat(node.next)]);
