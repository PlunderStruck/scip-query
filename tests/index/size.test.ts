import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { runEngine } from '../../src/reindex/engine.js';
import { type LongFile, longFiles } from '../support/long-files.js';
import { RUNS } from '../support/runs.js';

const SHORT_BYTES = 120_000;
const TIMES = 8;
/** Work that grows with the square of the size takes 64 times as long, and all else about 8 times. */
const MOST_TIMES = 28;
/** Below this, chance decides. */
const LEAST_MS = 800;

test('a file eight times as long takes about eight times as long', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scip-query-test-'));
  const scratch = join(root, 'scratch');
  mkdirSync(scratch);
  const milliseconds = async ({ ending, text }: LongFile, count: number): Promise<number> => {
    const file = `long${ending}`;
    writeFileSync(join(root, file), text(count));
    return (await runEngine({ root, files: [file], database: join(root, 'index.db'), scratch })).took;
  };
  try {
    await fc.assert(
      fc.asyncProperty(longFiles, async (file) => {
        const count = Math.ceil(SHORT_BYTES / file.each);
        let short = await milliseconds(file, count);
        let long = await milliseconds(file, count * TIMES);
        const isTooSlow = (): boolean => long > LEAST_MS && long > MOST_TIMES * short;
        // Something else may have kept the computer busy.
        for (let again = 0; again < 3 && isTooSlow(); again++) {
          short = Math.max(short, await milliseconds(file, count));
          long = Math.min(long, await milliseconds(file, count * TIMES));
        }
        expect(isTooSlow(), `${short} ms, and ${long} ms for ${TIMES} times as much:\n${file.text(2)}`).toBe(false);
      }),
      { numRuns: RUNS },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
