import { spawnSync } from 'node:child_process';
import { posix } from 'node:path';

/** What git says about each path: where the pattern is that fits, its line, the pattern and the path. */
const FIELDS = 4;
/** Git stops with this at a path it does not answer for. */
const REFUSED = 128;
/** Git answers for this one wherever it answers at all. */
const PLAIN = '.gitignore';

/** Which of these paths below a folder git ignores. They need not be there. Without git, none. */
export function ignoredPaths(root: string, paths: Iterable<string>): Set<string> {
  const ignored = new Set<string>();
  let open = new Map([...new Set(paths)].flatMap((path) => (path.startsWith('..') ? [] : [[path, [path]]])));
  while (open.size > 0) {
    const asked = [PLAIN, ...open.keys()];
    const { status, stdout } = spawnSync('git', ['check-ignore', '--stdin', '-z', '--verbose', '--non-matching'], {
      cwd: root,
      input: asked.join('\0'),
      encoding: 'utf8',
      maxBuffer: Infinity,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const fields = (stdout ?? '').split('\0');
    const answers = Math.floor(fields.length / FIELDS);
    for (let at = 1; at < answers; at += 1) {
      const pattern = fields[at * FIELDS + 2]!;
      if (pattern && !pattern.startsWith('!')) for (const path of open.get(asked[at]!)!) ignored.add(path);
    }
    if (status !== REFUSED || answers === 0) break;
    open = withFolderFor(asked[answers]!, asked.slice(answers), open);
  }
  return ignored;
}

/** Git does not look behind links or into submodules, so there the folder answers for all below it. */
function withFolderFor(
  refused: string,
  unanswered: readonly string[],
  open: ReadonlyMap<string, string[]>,
): Map<string, string[]> {
  const folder = posix.dirname(refused);
  const next = new Map<string, string[]>();
  for (const path of unanswered) {
    const asks = path.startsWith(`${folder}/`) ? folder : path;
    if (asks !== refused) next.set(asks, [...(next.get(asks) ?? []), ...open.get(path)!]);
  }
  return next;
}
