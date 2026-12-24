import fc from 'fast-check';
import { RUNS } from './runs.js';

fc.configureGlobal({
  numRuns: RUNS,
  // `PROPERTY_SHRINK=no` reports the first failure as it is, for cases that take long to run again and again.
  endOnFailure: process.env['PROPERTY_SHRINK'] === 'no',
  // Cases that never wait for anything would keep the test process from answering vitest, which gives up after a minute.
  asyncBeforeEach: () => new Promise((resolve) => setImmediate(resolve)),
});
