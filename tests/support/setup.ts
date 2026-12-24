import fc from 'fast-check';
import { RUNS } from './runs.js';

const { PROPERTY_SHRINK, PROPERTY_SEED, PROPERTY_PATH } = process.env;

fc.configureGlobal({
  numRuns: RUNS,
  // `PROPERTY_SHRINK=no` reports the first failure as it is, for cases that take long to run again and again.
  endOnFailure: PROPERTY_SHRINK === 'no',
  // The seed and path that a failure printed, to see it again: `PROPERTY_SEED=42 PROPERTY_PATH=7:1 npx vitest run …`
  ...(PROPERTY_SEED ? { seed: Number(PROPERTY_SEED), path: PROPERTY_PATH ?? '' } : {}),
  // Cases that never wait for anything would keep the test process from answering vitest, which gives up after a minute.
  asyncBeforeEach: () => new Promise((resolve) => setImmediate(resolve)),
});
