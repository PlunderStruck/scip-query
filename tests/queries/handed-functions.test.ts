import fc from 'fast-check';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { trace, traceBetween, type TraceNode } from '../../src/queries/navigation/trace.js';
import { type HandedProgram, handedPrograms, type Relationship } from '../support/handed-program.js';
import { type Files, withProject } from '../support/project.js';

/** A place by its name, and by its line too when it has no symbol, as in `F1.p0@12`. */
const nameOf = ({ name, symbol, line }: TraceNode): string => {
  const plain = name.replace(/\(\)$/, '');
  return plain.includes('.') && !plain.startsWith('Shape') && (!symbol || name.endsWith('()'))
    ? `${plain}@${line + 1}`
    : plain;
};

const isTable = (name: string): boolean => /^T\d$/.test(name);

const shown = (nodes: readonly TraceNode[]): Record<string, Relationship> =>
  Object.fromEntries(
    nodes
      .filter(({ name }) => !/^(?:enter|leave|T\d)\b(?!\.)/.test(name))
      .map((node) => [nameOf(node), node.relationship as Relationship] as const)
      .sort(),
  );

const wanted = (all: ReadonlyMap<string, Relationship>): Record<string, Relationship> =>
  Object.fromEntries([...all].filter(([name]) => !isTable(name)).sort());

test('trace follows functions through the properties that hold them', async () => {
  await fc.assert(
    fc.asyncProperty(handedPrograms, ({ files, callers, callees, handing }) =>
      withProject(files, (db) => {
        for (const [target, all] of callers) {
          const [, name, line] = /^(.*)@(\d+)$/.exec(target) ?? [];
          const file = name && Object.keys(files).find((path) => files[path]!.includes(`'${target}'`))!;
          const found = trace(db, file ? `${file}:${line}` : target)!;
          expect({ target, callers: shown(found.callers) }).toEqual({ target, callers: wanted(all) });
          for (const node of found.callers) {
            // The model does not say who uses a table.
            if (isTable(node.name) || node.omitted > 0) continue;
            const caller = nameOf(node);
            const next = node.next.map(nameOf);
            const only = handing.get(`${target} < ${caller}`);
            expect({ target, caller, next: (only ? next : next.filter((one) => !isTable(one))).sort() }).toEqual({
              target,
              caller,
              next: [...(only ?? callers.get(caller)!.keys())].filter((one) => only || !isTable(one)).sort(),
            });
          }
        }
        for (const [from, all] of callees)
          expect({ from, callees: shown(trace(db, from)!.callees) }).toEqual({ from, callees: wanted(all) });
      }),
    ),
  );
});

/** Everything that leads to a place. Whoever only calls it because something else hands it over leads no further. */
function leadingTo(target: string, { callers, handing }: HandedProgram): Set<string> {
  const found = new Set<string>();
  const further = new Set([target]);
  for (const place of further)
    for (const caller of callers.get(place)?.keys() ?? []) {
      found.add(caller);
      if (!handing.has(`${place} < ${caller}`)) further.add(caller);
    }
  return found;
}

test('trace between two functions finds the ways through properties, and no others', async () => {
  await fc.assert(
    fc.asyncProperty(handedPrograms, (program) =>
      withProject(program.files, (db) => {
        const functions = [...program.callees.keys()];
        const steps = (under: string, nodes: readonly TraceNode[]): [from: string, to: string][] =>
          nodes.flatMap((node) => [[under, nameOf(node)] as [string, string], ...steps(nameOf(node), node.next)]);
        for (const from of functions)
          for (const to of functions) {
            if (from === to) continue;
            const { relation, start, ways } = traceBetween(db, from, to)!;
            const leads = leadingTo(to, program).has(from);
            const led = leadingTo(from, program).has(to);
            if (leads || led)
              expect({ from, to, relation }).toEqual({ from, to, relation: expect.stringMatching(/^led?/) });
            if (relation === 'leads' || relation === 'led') expect(ways.length).toBeGreaterThan(0);
            for (const [caller, called] of steps(start?.name.replace('()', '') ?? '', ways)) {
              const known = program.callers.get(called);
              if (known && !isTable(caller))
                expect({ from, to, called, callers: [...known.keys()] }).toEqual({
                  from,
                  to,
                  called,
                  callers: expect.arrayContaining([caller]),
                });
            }
          }
      }),
    ),
  );
});

/** Runs a program, and tells which of its functions called which. */
function callsOf(files: Files): Set<string> {
  const modules = new Map<string, Record<string, unknown>>();
  const load = (path: string): Record<string, unknown> => {
    const known = modules.get(path);
    if (known) return known;
    const exports = {};
    modules.set(path, exports);
    const { outputText } = ts.transpileModule(files[path]!, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    new Function('exports', 'require', outputText)(exports, (from: string) => load(from.replace('./', 'src/') + '.ts'));
    return exports;
  };
  for (const path of ['src/f0.ts', 'src/f1.ts'])
    for (const run of Object.values(load(path))) if (typeof run === 'function') (run as (n: number) => void)(3);
  return new Set(load('src/log.ts')['seen'] as string[]);
}

test('whatever one function calls when a program runs is what trace expects', async () => {
  await fc.assert(
    fc.asyncProperty(handedPrograms, async ({ files, callers, around }) => {
      for (const call of callsOf(files)) {
        const [from, to] = call.split(' > ') as [string, string];
        const caller = around.get(from) ?? from;
        if (caller !== 'undefined' && caller !== to)
          expect({ call, callers: [...callers.get(to)!.keys()] }).toEqual({
            call,
            callers: expect.arrayContaining([caller]),
          });
      }
    }),
  );
});
