import fc from 'fast-check';
import { expect, test } from 'vitest';
import { trace, traceBetween, type TraceNode } from '../../src/queries/navigation/trace.js';
import { withProject } from '../support/project.js';

/** What a field starts with. `now()` runs as soon as one of the class is made, and `later()` when something runs it. */
const STARTS = {
  plain: (now: string) => now,
  nested: (now: string) => `[{ of: ${now} }]`,
  wrapped: (now: string, later: string) => `wrap(() => ${later} + 1, ${now})`,
  listed: (now: string, later: string) => `[${now}, () => ${later}] as const`,
  branched: (now: string, later: string) =>
    `wrap((n = 1) => { if (n > 1 && n < 5) { return n; } return n > 7 ? ${later} : 0; }, ${now})`,
  inner: (now: string, later: string) => `[${now}, class { run() { return ${later}; } }] as const`,
  handed: (now: string, later: string) => `on('saved', () => ${later}, ${now})`,
  object: (now: string, later: string) => `{ of: ${now}, run: () => ${later} }`,
  decorated: (now: string) => now,
} satisfies Record<string, (now: string, later: string) => string>;

type Kind = keyof typeof STARTS;

interface Field {
  kind: Kind;
  isUsed: boolean;
}

const program = fc.record({
  fields: fc.array(fc.record({ kind: fc.constantFrom(...(Object.keys(STARTS) as Kind[])), isUsed: fc.boolean() }), {
    minLength: 1,
    maxLength: 5,
  }),
  maker: fc.constantFrom('none', 'empty', 'calling'),
  isExported: fc.boolean(),
});

const number = (name: string): string => `export function ${name}(): number { return 1; }`;

function written(fields: readonly Field[], maker: string, isExported: boolean): string {
  const lines = fields.flatMap(({ kind, isUsed }, at) => {
    const start = STARTS[kind](`now${at}()`, `later${at}()`);
    const decorator = kind === 'decorated' ? `@D(() => later${at}()) ` : '';
    return [`  ${decorator}f${at} = ${start};`, ...(isUsed ? [`  use${at}() { return this.f${at}; }`] : [])];
  });
  const made = {
    none: [],
    empty: ['  constructor(readonly name: string) {}'],
    calling: ['  constructor() { own(); }'],
  };
  const names = fields.flatMap((_, at) => [`now${at}`, `later${at}`]);
  return [
    ...[...names, 'own'].map(number),
    'export function wrap<T>(run: () => T, first: number): { run: () => T } { return { run }; }',
    'export function on(name: string, run: () => number, first: number): string { return name; }',
    'export function D(run: () => number) { return (_: undefined, context: ClassFieldDecoratorContext): void => {}; }',
    `${isExported ? 'export ' : ''}class Service {`,
    ...lines,
    ...made[maker as keyof typeof made],
    '}',
    `export function main(): void { const service = new Service(${maker === 'empty' ? "''" : ''});`,
    ...fields.flatMap(({ isUsed }, at) => (isUsed ? [`  service.use${at}();`] : [])),
    '}',
  ].join('\n');
}

const plain = (name: string): string => name.replace('()', '');
const near = { room: 1_000, helpers: false };

const all = (nodes: readonly TraceNode[]): TraceNode[] => nodes.flatMap((node) => [node, ...all(node.next)]);

test('making a class runs what its fields start with, and whoever uses a field what waits in it', async () => {
  await fc.assert(
    fc.asyncProperty(program, async ({ fields, maker, isExported }) => {
      await withProject({ 'src/a.ts': written(fields, maker, isExported) }, (db) => {
        const makes = maker === 'none' ? 'Service' : 'Service.<constructor>';
        const callersOf = (name: string): string[] => trace(db, name, near)!.callers.map((one) => plain(one.name));
        for (const [at, { kind, isUsed }] of fields.entries()) {
          expect({ kind, isUsed, callers: callersOf(`now${at}`) }).toEqual({ kind, isUsed, callers: [makes] });
          if (kind === 'plain' || kind === 'nested') continue;
          const later = trace(db, `later${at}`, near)!.callers[0]!;
          const waits = { object: `Service.f${at}.run`, handed: makes, decorated: `Service.f${at}` };
          const expected = waits[kind as keyof typeof waits] ?? (isUsed ? `Service.f${at}` : makes);
          expect({ kind, isUsed, caller: plain(later.name) }).toEqual({ kind, isUsed, caller: expected });
          if (kind === 'handed') expect(later.within).toEqual([`f${at}`, "on('saved')"]);
          expect(callersOf(`Service.f${at}`)).toEqual([isUsed ? `Service.use${at}` : makes]);
        }

        const made = all(trace(db, makes, near)!.callees).map((one) => plain(one.name));
        const making = trace(db, 'main', near)!.callees.find((one) => plain(one.name) === makes)!;
        const run = all(making.next).map((one) => plain(one.name));
        for (const [at, { kind, isUsed }] of fields.entries()) {
          expect(run).toContain(`now${at}`);
          const isRun = kind === 'handed' || (!isUsed && !['plain', 'nested', 'decorated'].includes(kind));
          expect({ kind, isUsed, isRun: run.includes(`later${at}`) }).toEqual({ kind, isUsed, isRun });
        }
        expect(run.includes('own')).toBe(maker === 'calling');
        if (maker !== 'none') expect(made.sort()).toEqual(run.sort());

        // Asked for a class, trace shows its methods as well.
        const functions = ['main', ...(maker === 'none' ? [] : [makes])];
        const uses = fields.flatMap(({ isUsed }, at) => (isUsed ? [`Service.use${at}`] : []));
        for (const from of [...functions, ...uses])
          for (const { symbol, name } of all(trace(db, from, near)!.callees)) {
            if (!symbol || name === 'Service') continue;
            expect({ from, name, relation: traceBetween(db, from, symbol)!.relation }).toEqual({
              from,
              name,
              relation: 'leads',
            });
          }
      });
    }),
  );
});
