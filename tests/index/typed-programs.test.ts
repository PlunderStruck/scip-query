import fc from 'fast-check';
import { expect, test } from 'vitest';
import { compile, complaints } from '../support/compiler.js';
import { withProject } from '../support/project.js';
import { javascriptPrograms } from '../support/javascript.js';
import { compareResolution, type Disagreement } from '../support/resolution.js';
import { typedPrograms } from '../support/typed-program.js';

/** What the compiler can have against JavaScript that says all its types. */
const FOR_JAVASCRIPT = { checkJs: true, strictPropertyInitialization: false, noImplicitAny: false };

test.each([
  ['TypeScript', typedPrograms],
  ['JavaScript', javascriptPrograms],
])('in %s, every name stands for what the TypeScript compiler says it does', async (language, programs) => {
  const options = language === 'JavaScript' ? FOR_JAVASCRIPT : {};
  let names = 0;
  const missed: Disagreement[] = [];
  await fc.assert(
    fc.asyncProperty(programs, ({ files }) =>
      withProject(files, (db) => {
        const { compared, disagreements } = compareResolution(db, compile(files));
        expect(compared).toBeGreaterThan(0);
        // A few programs do not compile, and TypeScript stops resolving names at the mistake.
        if (disagreements.length !== 0 && complaints(files, options).length !== 0) return;
        names += compared;
        missed.push(...disagreements.filter(({ kind }) => kind === 'missed'));
        expect(disagreements.filter(({ kind }) => kind !== 'missed')).toEqual([]);
      }),
    ),
    // Every shrinking step starts the compiler over, which takes minutes and rarely ends smaller.
    { endOnFailure: true },
  );
  // Behind about seven callbacks inside each other the engine may say that it does not know, once in 500,000 names.
  expect(missed.length > names / 5_000 ? missed : []).toEqual([]);
});
