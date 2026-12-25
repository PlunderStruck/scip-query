import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cacheOwner, holdsOnlyCache, projectCachesDir } from './cache-layout.js';

/** Removes the indexes of project folders that are gone, such as those of deleted git worktrees. */
export function removeAbandonedCaches(): void {
  const all = projectCachesDir();
  for (const name of existsSync(all) ? readdirSync(all) : []) {
    const folder = join(all, name);
    try {
      if (isAbandoned(folder)) rmSync(folder, { recursive: true, force: true });
    } catch {
      // What cannot be looked at or removed now stays for the next time.
    }
  }
}

function isAbandoned(folder: string): boolean {
  if (!lstatSync(folder).isDirectory()) return false;
  const project = cacheOwner(folder);
  return project !== null && !statSync(project, { throwIfNoEntry: false }) && holdsOnlyCache(folder);
}
