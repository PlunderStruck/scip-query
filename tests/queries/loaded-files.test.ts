import fc from 'fast-check';
import { expect, test } from 'vitest';
import { fileMap } from '../../src/queries/map/file-map.js';
import { unnamedRefs } from '../../src/queries/navigation/refs.js';
import { trace, traceBetween, type TraceNode } from '../../src/queries/navigation/trace.js';
import { loadedFiles } from '../support/loaded-files.js';
import { withProject } from '../support/project.js';

const everything = (nodes: readonly TraceNode[]): TraceNode[] =>
  nodes.flatMap((node) => [node, ...everything(node.next)]);

const plain = (name: string): string => name.replace(/\(\)$/, '');

/** Room for all of these small programs, though paths are not followed. */
const CERTAIN = { room: 10_000, helpers: false };

test('refs lists what takes something of a file without naming it, and map which files name another by its path', async () => {
  await fc.assert(
    fc.asyncProperty(loadedFiles, ({ files, loaders, taken }) =>
      withProject(files, (db) => {
        for (const { selector, by } of taken)
          expect({ selector, by: unnamedRefs(db, selector).map(({ relativePath }) => relativePath) }).toEqual({
            selector,
            by,
          });
        for (const { file, target, relation } of loaders) {
          expect(fileMap(db, file).imports).toContainEqual({ file: target, relation });
          expect(fileMap(db, target).importedBy).toContainEqual({ file, relation });
        }
      }),
    ),
  );
});

test('trace shows what loading a file runs, and what loads it', async () => {
  await fc.assert(
    fc.asyncProperty(loadedFiles, ({ files, loaders, steps }) =>
      withProject(files, (db) => {
        const stepsBelow = (from: string, options = {}): string[] =>
          everything(trace(db, from, options)!.callees)
            .map(({ name }) => plain(name))
            .filter((name) => steps.includes(name))
            .sort();
        for (const { selector, steps: certain, perhaps } of loaders) {
          expect({ selector, steps: [...new Set(stepsBelow(selector, CERTAIN))] }).toEqual({
            selector,
            steps: certain,
          });
          expect({ selector, steps: [...new Set(stepsBelow(selector))] }).toEqual({
            selector,
            steps: [...certain, ...perhaps].sort(),
          });
        }
        for (const step of steps) {
          const leading = (options = {}): string[] => {
            const above = everything(trace(db, step, options)!.callers);
            return loaders
              .filter(({ file, name }) => above.some((one) => one.file === file && plain(one.name) === name))
              .map(({ selector }) => selector);
          };
          const wanted = (of: 'steps' | 'perhaps'): string[] =>
            loaders.filter((loader) => loader[of].includes(step)).map(({ selector }) => selector);
          expect({ step, from: leading(CERTAIN).filter((one) => !wanted('perhaps').includes(one)) }).toEqual({
            step,
            from: wanted('steps'),
          });
          expect({ step, from: leading() }).toEqual({ step, from: [...wanted('steps'), ...wanted('perhaps')] });
          for (const { selector, steps: certain, perhaps } of loaders) {
            const isWay = certain.includes(step) || perhaps.includes(step);
            const { relation } = traceBetween(db, selector, step)!;
            expect({ selector, step, leads: relation === 'leads' }).toEqual({ selector, step, leads: isWay });
          }
        }
      }),
    ),
  );
});
