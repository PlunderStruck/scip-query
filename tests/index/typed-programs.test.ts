import fc from 'fast-check';
import { expect, test } from 'vitest';
import { RUNS } from '../support/check-programs.js';
import { compile, complaints } from '../support/compiler.js';
import { withProject } from '../support/project.js';
import { compareResolution } from '../support/resolution.js';
import { typedPrograms } from '../support/typed-program.js';

test('every name stands for what the TypeScript compiler says it does', async () => {
  await fc.assert(
    fc.asyncProperty(typedPrograms, ({ files }) =>
      withProject(files, (db) => {
        const { compared, disagreements } = compareResolution(db, compile(files));
        expect(compared).toBeGreaterThan(0);
        // About one program in 2,000 does not compile, and TypeScript stops resolving names at the mistake.
        if (disagreements.length !== 0 && complaints(files).length !== 0) return;
        expect(disagreements).toEqual([]);
      }),
    ),
    // Every shrinking step starts the compiler over, which takes minutes and rarely ends smaller.
    { numRuns: RUNS, endOnFailure: true },
  );
});
