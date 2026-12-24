import { posix } from 'node:path';
import { changedTogether, latestCommits, type ChangedTogether } from '../../analysis/git-history.js';
import { isGenerated } from '../../analysis/source-roles.js';
import { classifyFile } from '../../source/file-kind.js';
import { projectFileExists } from '../../source/project-file-boundary.js';
import type { ScipDatabase } from '../../storage/db.js';
import { fileDependencies } from '../../symbols/file-dep-graph.js';
import { resolveFile } from '../../symbols/target.js';

/** Why two files are known to belong together, or null when only the history says so. */
export type KnownLink = 'dependency' | 'declared' | null;

export interface CoChangePair extends ChangedTogether {
  link: KnownLink;
}

export interface CoChange {
  /** The file asked about, or null for the whole project. */
  file: string | null;
  /** Commits looked at. Null when there is no git history. */
  commits: number | null;
  /** Strongest first. */
  pairs: CoChangePair[];
  /** Further pairs that `limit` left out. */
  omitted: number;
}

export interface CoChangeOptions {
  /** How many commits must have changed both files. */
  minTogether?: number;
  /** Also pairs that a dependency or the configuration explains. */
  includeLinked?: boolean;
  limit?: number;
}

const COMMITS = 2_000;
/** A pair is reported when at least this share of the changes to one file also changed the other. */
const SHARE = 0.6;
/** The weight of one commit that changed nothing but the two files. */
const FOCUSED = 1;

const NOISE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|[^/]+[.-]lock(?:\.(?:ya?ml|json))?|bun\.lockb|\.SRCINFO|CHANGELOG(?:\.[a-z]+)?|[^/]+\.(?:map|tsbuildinfo))$|(?:^|\/)(?:dist|build|out|node_modules)\//i;
const PROSE = /\.(?:md|mdx|rst|adoc|txt|jsonl|csv|tsv)$/i;
const TRANSLATIONS = /(?:^|\/)(?:locales?|i18n|translations|messages)\//i;

/** Lock files, changelogs and generated files change with everything. */
export const changesWithEverything = (file: string): boolean => NOISE.test(file) || isGenerated(file);

/**
 * Files that commits keep changing together. For the whole project it lists
 * pairs that nothing in the code connects, where a change to one is easily
 * made without the other. For one file it lists every such partner.
 */
export function coChange(db: ScipDatabase, asked?: string, options: CoChangeOptions = {}): CoChange {
  const root = db.config.projectRoot;
  const file = asked === undefined ? null : projectFileExists(root, asked) ? asked : resolveFile(db, asked);
  const commits = latestCommits(root, COMMITS, file ?? undefined);
  if (!commits) return { file, commits: null, pairs: [], omitted: 0 };

  const present = new Map<string, boolean>();
  const isPresent = (name: string): boolean => {
    const known = present.get(name) ?? projectFileExists(root, name);
    present.set(name, known);
    return known;
  };
  const isWanted = (name: string): boolean =>
    name === file ||
    (!changesWithEverything(name) && (file !== null || (!PROSE.test(name) && classifyFile(name) !== 'test')));
  const { minTogether = file === null ? 4 : 2, limit = 30 } = options;
  const candidates = changedTogether(commits, isWanted, file ?? undefined)
    .filter(({ together }) => together >= minTogether)
    .filter(
      ({ files, together, changes, weight }) =>
        file !== null || (weight >= FOCUSED && together >= SHARE * Math.min(...changes) && !isObvious(...files)),
    )
    .filter(({ files }) => files.every(isPresent))
    .sort((left, right) => right.weight - left.weight || right.together - left.together);

  const linkBetween = linkFinder(db);
  const found = candidates
    .map((pair) => ({ ...pair, link: linkBetween(...pair.files) }))
    .filter(({ link }) => link === null || file !== null || options.includeLinked);
  const pairs = found.slice(0, limit);
  return { file, commits: commits.length, pairs, omitted: found.length - pairs.length };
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

function linkFinder(db: ScipDatabase): (first: string, second: string) => KnownLink {
  const declared = (db.config.declaredCouplings ?? []).map(({ files }) => new Set(files));
  const dependencies = new Map<string, ReadonlyMap<string, unknown>>();
  const uses = (from: string, to: string): boolean => {
    const known = dependencies.get(from) ?? fileDependencies(db, 'forward', [from]);
    dependencies.set(from, known);
    return known.has(to);
  };
  return (first, second) => {
    if (declared.some((group) => group.has(first) && group.has(second))) return 'declared';
    return uses(first, second) || uses(second, first) ? 'dependency' : null;
  };
}
