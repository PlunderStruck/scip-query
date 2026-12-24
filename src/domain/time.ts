/**
 * Returns process-local monotonic milliseconds for elapsed-time decisions.
 *
 * Unlike civil time, this value is not a timestamp and must never be
 * persisted or compared across process sessions. Its only contract is that
 * it does not move backward while this process is running.
 */
export function monotonicNowMs(): number {
  return performance.now();
}
