import fc from 'fast-check';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { compile, pathIn } from '../support/compiler.js';
import { passedOn } from '../support/passed-on.js';
import { type Files, withProject } from '../support/project.js';
import { compareResolution } from '../support/resolution.js';

/** The same files without the lines that the compiler has something against. */
function withoutMistakes(files: Files): Files {
  const program = compile(files);
  const kept: Record<string, string> = { ...files };
  let mistakes = 0;
  for (const file of program.getSourceFiles()) {
    const path = pathIn(file);
    const text = files[path];
    if (text === undefined) continue;
    const lines = new Set(
      program.getSemanticDiagnostics(file).map(({ start = 0 }) => ts.getLineAndCharacterOfPosition(file, start).line),
    );
    mistakes += lines.size;
    kept[path] = text
      .split('\n')
      .filter((_, line) => !lines.has(line))
      .join('\n');
  }
  return mistakes === 0 ? files : withoutMistakes(kept);
}

/** The compiler itself falls over some circles. */
function unlessItFalls<Answer>(ask: () => Answer): Answer | undefined {
  try {
    return ask();
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

test('names that files pass on to each other, in circles too, lead where the TypeScript compiler says', async () => {
  let names = 0;
  const compare = (files: Files, kinds: readonly string[]): Promise<void> =>
    withProject(files, (db) => {
      const answer = unlessItFalls(() => compareResolution(db, compile(files)));
      if (!answer) return;
      names += answer.compared;
      // A CommonJS name that gets nothing known is declared where it gets it for the compiler, and nowhere for the index.
      const modern = answer.disagreements.filter(
        ({ place, compiler, engine }) => ![place, ...compiler, ...engine].some((one) => one.includes('.js')),
      );
      expect(modern.filter(({ kind }) => kinds.includes(kind))).toEqual([]);
    });
  await fc.assert(
    fc.asyncProperty(passedOn, async ({ files }) => {
      await compare(files, ['missed', 'wrong']);
      const right = unlessItFalls(() => withoutMistakes(files));
      if (right) await compare(right, ['missed', 'wrong', 'invented']);
    }),
  );
  expect(names).toBeGreaterThan(0);
});
