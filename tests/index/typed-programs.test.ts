import fc from 'fast-check';
import { expect, test } from 'vitest';
import { compile, complaints } from '../support/compiler.js';
import { compareKeys, type KeyComparison } from '../support/keys.js';
import { compareOverrides } from '../support/overrides.js';
import { type Files, tsconfig, withProject } from '../support/project.js';
import { costlyPrograms } from '../support/costly-program.js';
import { crowdedPrograms } from '../support/crowded-program.js';
import { filledPrograms } from '../support/filled-program.js';
import { javascriptPrograms } from '../support/javascript.js';
import { literalPrograms } from '../support/literal-program.js';
import { compareResolution, type Disagreement } from '../support/resolution.js';
import { typedPrograms } from '../support/typed-program.js';

/** What the compiler can have against JavaScript that says all its types. */
const FOR_JAVASCRIPT = { checkJs: true, strictPropertyInitialization: false, noImplicitAny: false };

/** Without strict checks, a second value of another type is not in vain, and mixing the two makes many things `any`. */
const isLoose = ({ files }: { files: Files }): boolean => !Object.values(files).some((text) => text.includes(' ?? ('));

test.each([
  ['TypeScript', typedPrograms],
  ['TypeScript with values written out', filledPrograms],
  ['TypeScript with types that take long', costlyPrograms],
  ['TypeScript on a few long lines', crowdedPrograms],
  ['TypeScript that passes literals around', literalPrograms],
  ['JavaScript', javascriptPrograms],
  ['TypeScript without strict checks', typedPrograms.filter(isLoose)],
  ['JavaScript without strict checks', javascriptPrograms.filter(isLoose)],
])('in %s, every name stands for what the TypeScript compiler says it does', async (language, programs) => {
  // Without `noImplicitAny` the compiler gives up on `const list = []`, where the engine still says what is put into it.
  const checks = language.endsWith('without strict checks') ? { strict: false, noImplicitAny: true } : {};
  let names = 0;
  let count = 0;
  const missed: Disagreement[] = [];
  const otherKeys: KeyComparison[] = [];
  await fc.assert(
    fc.asyncProperty(programs, ({ files }) =>
      withProject({ ...files, 'tsconfig.json': tsconfig(checks) }, (db) => {
        const program = compile(files, checks);
        const { compared, disagreements } = compareResolution(db, program);
        const keys = compareKeys(db, program);
        expect(compared).toBeGreaterThan(0);
        // A few programs do not compile, and TypeScript stops resolving names at the mistake.
        const isAgreed = [disagreements, keys.missed, keys.wrong].every((found) => found.length === 0);
        if (
          !isAgreed &&
          complaints(files, { ...checks, ...(language.startsWith('JavaScript') ? FOR_JAVASCRIPT : {}) }).length !== 0
        )
          return;
        names += compared;
        count += 1;
        missed.push(...disagreements.filter(({ kind }) => kind === 'missed'));
        expect(disagreements.filter(({ kind }) => kind !== 'missed')).toEqual([]);
        if (keys.missed.length + keys.wrong.length > 0) otherKeys.push(keys);
        expect(compareOverrides(db, program)).toMatchObject({ missed: [], invented: [] });
      }),
    ),
    // Every shrinking step starts the compiler over, which takes minutes and rarely ends smaller.
    { endOnFailure: true },
  );
  // Behind about seven callbacks inside each other the engine may say that it does not know, once in 500,000 names.
  expect(missed.length > names / 5_000 ? missed : []).toEqual([]);
  // What a literal is wanted for is a guess for the compiler too where a type parameter learns from that very literal.
  // In one program of 4,000 the two guess differently.
  expect(otherKeys.length > 1 + count / 1_000 ? otherKeys : []).toEqual([]);
});
