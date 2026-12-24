/** Which folder is the project when somebody works in a folder inside it. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * The nearest folder around this one, or this one itself, that has settings for
 * scip-query or is the top of a git repository. Where neither is, the folder
 * stands for itself, and so does one that the repository around it ignores.
 */
export function projectAround(folder: string): string {
  const home = homedir();
  for (let at = folder; ; at = dirname(at)) {
    // Some people keep the settings in their home folder in git, which does not make one project of all they have.
    if (at === home && at !== folder) return folder;
    if (existsSync(join(at, '.scipquery.json'))) return at;
    if (existsSync(join(at, '.git'))) return at === folder || !isIgnored(at, folder) ? at : folder;
    if (dirname(at) === at) return folder;
  }
}

const isIgnored = (root: string, folder: string): boolean =>
  spawnSync('git', ['check-ignore', '-q', folder], { cwd: root, stdio: 'ignore', timeout: 30_000 }).status === 0;
