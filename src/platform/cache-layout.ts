import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { ProjectConfig } from '../domain/types.js';
import {
  isPathInsideProject,
  normalizeSafeProjectRelativePath,
  UnsafeProjectPathError,
} from '../domain/path-normalization.js';
import { readSmallArtifactText } from './bounded-file.js';
import { cliVersion } from './package.js';

/** Names the project a cache folder belongs to, so no other folder is ever treated as disposable. */
const OWNER_FILE = '.scip-query-cache-owner.json';
const OWNER_SCHEMA_VERSION = 1;

/** Everything any version of scip-query has written into a cache folder. */
const KNOWN_ENTRIES = new Set([
  '.scipquery-generations',
  'affected-shadow-latest.json',
  'affected-shadow.jsonl',
  'agent-hooks',
  'augment-vue-meta.json',
  'cache-lifecycle.lock',
  'health-report-cache.json',
  'git-worktree-context.json',
  'index.lock',
  'index.scip',
  'language-indexes',
  'meta.json',
  'shared-cache.json',
  'update.lock',
  'watch-activity.json',
  'watch-refresh-requests',
  'watch-state.json',
  'watch.lock',
]);
const KNOWN_ENTRY_PATTERN =
  /^(?:(?:index|evidence|runtime-boundaries)\.db(?:-wal|-shm|-journal)?|reindex-.*|rust-.*|typescript-.*|git-worktree-context\.json\.tmp-.*|\.scip-query-cache-owner\.json.*)$/;

export interface IndexStoragePaths {
  cacheDir: string;
  dbPath: string;
}

/** The folder holding this project's index. Creates it, and refuses a folder that holds something else. */
export function resolveIndexStoragePaths(projectRoot: string, config?: ProjectConfig): IndexStoragePaths {
  const root = realpathSync(projectRoot);
  const cacheDir = claimCacheDir(root, resolveCacheDirPath(root, config));
  return { cacheDir, dbPath: join(cacheDir, 'index.db') };
}

/** Where the cache folder is or would be, without creating it. */
export function resolveCacheDirPath(projectRoot: string, config?: ProjectConfig): string {
  const root = realpathSync(projectRoot);
  const override = process.env['SCIP_QUERY_CACHE_DIR'];
  if (override) return resolve(override);
  if (config?.dbPath) return resolveConfiguredCacheDir(root, config.dbPath);
  const projectHash = createHash('sha256').update(root).digest('hex').slice(0, 12);
  return join(projectCachesDir(), projectHash);
}

/** What belongs to no project. */
export const userCacheDir = (): string =>
  join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'scip-query');

/** Where the cache folders of all projects are that do not say otherwise. */
export const projectCachesDir = (): string => join(userCacheDir(), 'projects');

/** Make everything in a cache folder readable by its owner only. */
export function hardenOwnedCacheTreeIfOwned(projectRoot: string, cacheDir: string): boolean {
  if (!existsSync(join(cacheDir, OWNER_FILE))) return false;
  assertOwned(realpathSync(projectRoot), realpathSync(cacheDir));
  harden(cacheDir);
  return true;
}

function claimCacheDir(root: string, cacheDir: string): string {
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const physical = realpathSync(cacheDir);
  const owner = join(physical, OWNER_FILE);
  if (!existsSync(owner)) {
    assertAdoptable(physical);
    harden(physical);
    const record = {
      schemaVersion: OWNER_SCHEMA_VERSION,
      canonicalProjectRoot: root,
      canonicalCacheDir: physical,
      creatorVersion: cliVersion,
    };
    const candidate = `${owner}.tmp-${process.pid}-${randomUUID()}`;
    try {
      writeFileSync(candidate, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      linkSync(candidate, owner);
    } catch (error) {
      // Another process claimed the folder first; the check below decides whether it is the same project.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      rmSync(candidate, { force: true });
    }
  }
  assertOwned(root, physical);
  makePrivate(physical, 0o700);
  return physical;
}

/** The project that a cache folder belongs to, or null when nothing there says so. */
export function cacheOwner(cacheDir: string): string | null {
  try {
    return ownerRecorded(realpathSync(cacheDir));
  } catch {
    return null;
  }
}

function assertOwned(root: string, physical: string): void {
  if (ownerRecorded(physical) !== root)
    throw ownershipError(physical, 'ownership record belongs to a different project');
}

function ownerRecorded(physical: string): string {
  const owner = join(physical, OWNER_FILE);
  if (!lstatSync(owner, { throwIfNoEntry: false })?.isFile())
    throw ownershipError(physical, 'missing regular ownership record');
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(readSmallArtifactText(owner, 'cache ownership record')) as Record<string, unknown>;
  } catch (error) {
    throw ownershipError(
      physical,
      `malformed ownership record: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const { schemaVersion, canonicalProjectRoot: root, canonicalCacheDir } = record;
  if (schemaVersion !== OWNER_SCHEMA_VERSION || typeof root !== 'string')
    throw ownershipError(physical, 'malformed ownership record');
  if (canonicalCacheDir !== physical)
    throw ownershipError(physical, 'ownership record names a different cache directory');
  return root;
}

/** What scip-query has not written into a cache folder. */
const unknownIn = (cacheDir: string): string[] =>
  readdirSync(cacheDir).filter((name) => !KNOWN_ENTRIES.has(name) && !KNOWN_ENTRY_PATTERN.test(name));

export const holdsOnlyCache = (cacheDir: string): boolean => unknownIn(cacheDir).length === 0;

function assertAdoptable(cacheDir: string): void {
  const unknown = unknownIn(cacheDir);
  if (unknown.length)
    throw ownershipError(cacheDir, `unrecognized existing entries: ${unknown.slice(0, 3).join(', ')}`);
}

function harden(path: string): void {
  // Temporary files of a running update can disappear between listing and checking.
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isFile()) return makePrivate(path, 0o600);
  if (!stat.isDirectory()) throw ownershipError(path, 'the cache contains a symlink or a special file');
  makePrivate(path, 0o700);
  for (const name of readdirSync(path)) harden(join(path, name));
}

function makePrivate(path: string, mode: number): void {
  if (process.platform === 'win32') return;
  const now = lstatSync(path, { throwIfNoEntry: false });
  if (!now || (now.mode & 0o777) === mode) return;
  try {
    chmodSync(path, mode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function resolveConfiguredCacheDir(root: string, configuredPath: string): string {
  let relativePath: string;
  try {
    relativePath = normalizeSafeProjectRelativePath(configuredPath);
  } catch (error) {
    if (error instanceof UnsafeProjectPathError) throw unsafePathError(configuredPath, error.reason);
    throw error;
  }
  const candidate = resolve(root, ...relativePath.split('/'));
  if (candidate === root || !isPathInsideProject(root, candidate))
    throw unsafePathError(configuredPath, 'outside-project');
  let ancestor = candidate;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const physical = realpathSync(ancestor);
  if (physical !== root && !isPathInsideProject(root, physical))
    throw unsafePathError(configuredPath, 'symlink-escape');
  return candidate;
}

function unsafePathError(configuredPath: string, reason: string): Error {
  return Object.assign(
    new Error(
      `refusing unsafe project dbPath ${JSON.stringify(configuredPath)} (${reason}); ` +
        'use a repository-relative directory that remains inside the checkout',
    ),
    { name: 'UnsafeCachePathError', code: 'SCIP_QUERY_UNSAFE_CACHE_PATH', configuredPath, reason },
  );
}

function ownershipError(cacheDir: string, reason: string): Error {
  return Object.assign(
    new Error(
      `refusing unowned cache directory ${JSON.stringify(cacheDir)} (${reason}); ` +
        'move unrelated data elsewhere or choose a new empty dbPath',
    ),
    { name: 'CacheOwnershipError', code: 'SCIP_QUERY_CACHE_OWNERSHIP', cacheDir, reason },
  );
}
