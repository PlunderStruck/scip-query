import { readFileSync, statSync } from 'node:fs';

const MAX_BYTES = 1_000_000;

/** The text of a file somebody wrote, or null for what is missing or too large for that. */
export function readSmall(path: string): string | null {
  try {
    return statSync(path).size > MAX_BYTES ? null : readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}
