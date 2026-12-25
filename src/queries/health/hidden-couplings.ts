import { posix } from 'node:path';
import {
  changedTogether,
  changesWithEverything,
  type ChangedTogether,
  type Commit,
} from '../../analysis/git-history.js';
import { classifyFile } from '../../domain/file-kind.js';
import { projectFileExists } from '../../source/project-file-boundary.js';
import type { ScipDatabase } from '../../storage/db.js';
import { fileGraph } from '../../symbols/file-dep-graph.js';

/** A pair is reported when this many commits changed both files, and at least this share of the changes to one of them. */
const TOGETHER = 4;
const SHARE = 0.6;
/** The weight of one commit that changed nothing but the two files. */
const FOCUSED = 1;

const PROSE = /\.(?:md|mdx|rst|adoc|txt|jsonl|csv|tsv)$/i;
const TRANSLATIONS = /(?:^|\/)(?:locales?|i18n|translations|messages)\//i;

/**
 * Files that commits keep changing together although nothing in the code connects them, so that a change to one is
 * easily made without the other. The strongest come first. Couplings that the configuration declares are known.
 */
export function hiddenCouplings(db: ScipDatabase, commits: readonly Commit[]): ChangedTogether[] {
  const graph = fileGraph(db);
  const connected = (first: string, second: string): boolean =>
    graph.get(first)?.has(second) === true || graph.get(second)?.has(first) === true;
  const declared = (db.config.declaredCouplings ?? []).map(({ files }) => new Set(files));
  const isWanted = (file: string): boolean =>
    !changesWithEverything(db, file) && !PROSE.test(file) && classifyFile(file) !== 'test';
  return changedTogether(commits, isWanted)
    .filter(
      ({ files, together, changes, weight }) =>
        together >= TOGETHER &&
        weight >= FOCUSED &&
        together >= SHARE * Math.min(...changes) &&
        !isObvious(...files) &&
        !connected(...files) &&
        !declared.some((group) => files.every((file) => group.has(file))) &&
        files.every((file) => projectFileExists(db.config.projectRoot, file)),
    )
    .sort((left, right) => right.weight - left.weight || right.together - left.together);
}

/** Pairs whose names already say that they change together. */
function isObvious(first: string, second: string): boolean {
  if (TRANSLATIONS.test(first) && TRANSLATIONS.test(second)) return true;
  const [one, two] = [posix.parse(first), posix.parse(second)];
  const sameFolder = one.dir === two.dir;
  // Card.vue, Card.css and Card.script.ts, or en/common.json and fr/common.json.
  return sameFolder
    ? one.base.split('.')[0] === two.base.split('.')[0]
    : one.base === two.base && one.ext === '.json' && posix.dirname(one.dir) === posix.dirname(two.dir);
}
