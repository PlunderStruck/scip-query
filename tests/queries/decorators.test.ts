import fc from 'fast-check';
import { expect, test } from 'vitest';
import { refs } from '../../src/queries/navigation/refs.js';
import { trace, traceBetween, type TraceNode } from '../../src/queries/navigation/trace.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

/** `bare` ones stand there without a call, as `@Injectable` does. */
const STYLES = ['function', 'arrow', 'bare'] as const;
const DECORATORS = 3;
const WORKERS = 3;

const DECLARED: Readonly<Record<(typeof STYLES)[number], (at: number) => string>> = {
  function: (at) => `export function D${at}(..._: unknown[]): any {\n  wrap${at}();\n  return () => {};\n}`,
  arrow: (at) => `export const D${at} = (..._: unknown[]): any => {\n  wrap${at}();\n  return () => {};\n};`,
  bare: (at) => `export function D${at}(..._: any[]): any {\n  wrap${at}();\n}`,
};

/** How a decorator is written, with what it is given. */
const CALLED = ['()', "('/pay')", '(given())', '(\n  { run: handed },\n)'];
const AROUND: readonly ((text: string) => string)[] = [
  (text) => `@${text}`,
  (text) => `@all.${text}`,
  (text) => `@(${text})`,
  (text) => `@(all.${text})`,
];

const use = fc.record({
  which: fc.nat({ max: DECORATORS - 1 }),
  called: fc.constantFrom(...CALLED),
  around: fc.constantFrom(...AROUND),
});
type Use = typeof use extends fc.Arbitrary<infer T> ? T : never;
const uses = fc.array(use, { maxLength: 3 });

const member = fc.record({
  kind: fc.constantFrom('method', 'static', 'getter'),
  decorators: uses,
  parameters: fc.array(uses, { maxLength: 2 }),
  workers: fc.uniqueArray(fc.nat({ max: WORKERS - 1 })),
  /** A decorator that its body calls as any other function. */
  calls: fc.option(fc.nat({ max: DECORATORS - 1 }), { nil: undefined }),
  isRun: fc.boolean(),
});

const program = fc.record({
  styles: fc.array(fc.constantFrom(...STYLES), { minLength: DECORATORS, maxLength: DECORATORS }),
  ofClass: uses,
  ofField: uses,
  ofMaker: fc.array(uses, { maxLength: 2 }),
  members: fc.array(member, { minLength: 1, maxLength: 4 }),
});

const once = <T>(all: readonly T[]): T[] => [...new Set(all)];
const decoratorsOf = (all: readonly Use[]): string[] => once(all.map(({ which }) => `D${which}`));
const sorted = (all: readonly string[]): string[] => [...all].sort();

interface Member {
  name: string;
  used: Use[];
  /** Functions of the project that its body calls. */
  calls: string[];
  isRun: boolean;
}

function written({
  styles,
  ofClass,
  ofField,
  ofMaker,
  members,
}: typeof program extends fc.Arbitrary<infer T> ? T : never) {
  const text = ({ which, called, around }: Use): string => around(`D${which}${styles[which] === 'bare' ? '' : called}`);
  const before = (all: readonly Use[], end: string): string => all.map((one) => `${text(one)}${end}`).join('');
  const given = (all: readonly (readonly Use[])[]): string =>
    all.map((one, at) => `${before(one, ' ')}p${at}?: number`).join(', ');
  const all = members.map(({ kind, decorators, parameters, workers, calls, isRun }, at): [Member, string] => {
    const own = kind === 'getter' ? [] : parameters;
    const body = [...workers.map((one) => `work${one}`), ...(calls === undefined ? [] : [`D${calls}`])];
    const head = { method: '', static: 'static ', getter: 'get ' }[kind];
    return [
      { name: `Service.m${at}`, used: [...decorators, ...own.flat()], calls: body, isRun },
      `  ${before(decorators, '\n  ')}${head}m${at}(${given(own)}) {\n${body.map((one) => `    ${one}();\n`).join('')}    return 1;\n  }\n`,
    ];
  });
  const run = members.flatMap(({ kind, isRun }, at) => {
    const call = `${kind === 'static' ? 'Service' : 'service'}.m${at}${kind === 'getter' ? '' : '()'}`;
    return isRun ? [`  void ${call};\n`] : [];
  });
  const files = {
    'src/wraps.ts': Array.from({ length: DECORATORS }, (_, at) => `export function wrap${at}() {}\n`).join(''),
    'src/decorators.ts': `import { ${Array.from({ length: DECORATORS }, (_, at) => `wrap${at}`).join(', ')} } from './wraps';\n${styles.map((style, at) => DECLARED[style](at)).join('\n')}\n`,
    'src/work.ts': `${Array.from({ length: WORKERS }, (_, at) => `export function work${at}() {}\n`).join('')}export function given() {}\nexport function handed() {}\n`,
    'src/service.ts': `import { D0, D1, D2 } from './decorators';\nimport * as all from './decorators';\nimport { given, handed, work0, work1, work2 } from './work';\n${before(ofClass, '\n')}export class Service {\n  ${before(ofField, '\n  ')}field = 1;\n  constructor(${given(ofMaker)}) {}\n${all.map(([, one]) => one).join('')}}\n`,
    'src/run.ts': `import { Service } from './service';\nexport function run() {\n  const service = new Service();\n${run.join('')}  return service;\n}\n`,
  };
  return { files, all: all.map(([one]) => one) };
}

/** What stands in the parentheses of the decorators, which `D0` without them has none of. */
const givenTo = (all: readonly Use[], styles: readonly string[], text: string): boolean =>
  all.some(({ which, called }) => styles[which] !== 'bare' && called.includes(text));

const plainNames = (nodes: readonly TraceNode[]): string[] => sorted(nodes.map(({ name }) => name.replace('()', '')));

test('decorators are said of what they decorate, and whoever calls that neither sets them off nor leads to them', async () => {
  await fc.assert(
    fc.asyncProperty(program, async (asked) => {
      const { files, all } = written(asked);
      await withProject(files, (db) => {
        const near = { room: 1_000, helpers: false };
        for (const { name, used, calls } of all) {
          const { decorators, callees } = trace(db, name, near)!;
          expect(decorators).toEqual(decoratorsOf(used));
          const handed = ['given', 'handed'].filter((one) => givenTo(used, asked.styles, one));
          expect(plainNames(callees)).toEqual(sorted([...calls, ...handed]));
        }
        const whole = trace(db, 'Service', near)!;
        expect(whole.decorators).toEqual(decoratorsOf([...asked.ofClass, ...asked.ofField]));

        const runs = trace(db, 'run', near)!.callees;
        for (const { name, used } of all.filter(({ isRun }) => isRun)) {
          const row = runs.find((one) => one.name.replace('()', '') === name)!;
          expect(row.decorators).toEqual(decoratorsOf(used));
        }

        const holders: Member[] = [
          ...all,
          { name: 'Service', used: asked.ofClass, calls: [], isRun: true },
          { name: 'Service.<constructor>', used: asked.ofMaker.flat(), calls: [], isRun: true },
          { name: 'Service.field', used: asked.ofField, calls: [], isRun: false },
        ];
        for (const at of asked.styles.keys()) {
          const decorator = `D${at}`;
          const [calling, decorated] = [
            all.filter(({ calls }) => calls.includes(decorator)),
            holders.filter(({ used, calls }) => decoratorsOf(used).includes(decorator) && !calls.includes(decorator)),
          ];
          for (const helpers of [false, true]) {
            const { callers } = trace(db, decorator, { ...near, helpers })!;
            const by = (how: TraceNode['relationship']): TraceNode[] =>
              callers.filter(({ relationship }) => relationship === how);
            expect(plainNames(by('call'))).toEqual(sorted(calling.map(({ name }) => name)));
            expect(plainNames(by('decorates'))).toEqual(sorted(decorated.map(({ name }) => name)));
            expect(callers.length).toBe(calling.length + decorated.length);
            for (const node of by('decorates')) {
              const { isRun } = decorated.find(({ name }) => name === node.name.replace('()', ''))!;
              expect(node.next.length + node.omitted).toBe(isRun ? 1 : 0);
              if (!helpers) expect([node.next, node.why]).toEqual([[], isRun ? 'decorates' : undefined]);
            }
          }
          for (const { name } of decorated) {
            const { relation, ways } = traceBetween(db, name, `wrap${at}`)!;
            expect(relation).toBe('leads');
            const way = ways.find((one) => one.name.replace('()', '') === decorator || one.relationship === 'part')!;
            const step = way.relationship === 'part' ? way.next[0]! : way;
            expect([step.relationship, plainNames(step.next)]).toEqual(['decorates', [`wrap${at}`]]);
          }
          const lines = refs(db, decorator).filter(({ use: how }) => how === 'decorator');
          expect(lines.length > 0).toBe(holders.some(({ used }) => decoratorsOf(used).includes(decorator)));
        }
      });
    }),
    { numRuns: RUNS },
  );
});
