/** Run by `update-notice.ts` in a process of its own: ask npm for the latest version and note it down. */
import { isRecordObject } from '../domain/record-validation.js';
import { writeLastCheck } from './update-notice.js';

const [, , folder] = process.argv;
if (folder) {
  const response = await fetch('https://registry.npmjs.org/scip-query/latest', { signal: AbortSignal.timeout(10_000) });
  const body: unknown = response.ok ? await response.json() : undefined;
  if (isRecordObject(body) && typeof body['version'] === 'string')
    writeLastCheck(folder, { checkedAt: Date.now(), latestVersion: body['version'] });
}
