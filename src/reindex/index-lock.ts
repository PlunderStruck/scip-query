import { setTimeout as delay } from 'node:timers/promises';
import { readProcessIdentity } from '../platform/process-identity.js';
import { tryAcquireProcessFileLock } from '../platform/process-file-lock.js';

const POLL_MS = 25;

interface IndexLockOptions {
  /** How long to wait for another process to finish updating the index. Forever when absent. */
  waitMs?: number;
  /** Called once when another process holds the lock. */
  onWait?: (owner: number | undefined) => void;
  signal?: AbortSignal;
}

/** Let one process at a time update the index beside this lock. Returns its release, or `null` after `waitMs`. */
export async function acquireIndexLock(path: string, options: IndexLockOptions = {}): Promise<(() => void) | null> {
  const started = performance.now();
  for (let waiting = false; ; waiting = true) {
    options.signal?.throwIfAborted();
    const attempt = tryAcquireProcessFileLock(path, {
      kind: 'reindex',
      processIdentity: readProcessIdentity(process.pid),
      directoryDurability: 'recoverable',
    });
    if (attempt.kind === 'acquired') return () => void attempt.lock.release();
    if (!waiting) options.onWait?.(attempt.observation.record?.pid);
    if (performance.now() - started >= (options.waitMs ?? Infinity)) return null;
    await delay(POLL_MS, undefined, { signal: options.signal });
  }
}
