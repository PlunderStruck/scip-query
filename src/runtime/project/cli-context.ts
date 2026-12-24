import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import type { ProjectConfig, ScipQueryConfig } from '../../domain/types.js';
import { resolveIndexStoragePaths, type IndexStoragePaths } from '../../platform/cache-layout.js';
import { projectAround } from '../../platform/project-root.js';
import { withProjectListingCache } from '../../platform/project-listing.js';
import { ScipDatabase } from '../../storage/db.js';
import { readSuppressionDir } from '../../storage/suppression-store.js';
import { loadProjectConfig } from './config.js';

const ROOTS = new Map<string, string>();

/** The project around the current folder, unless the environment names another one. */
export function resolveProjectRoot(): string {
  const named = process.env['SCIP_QUERY_PROJECT_ROOT'];
  if (named) return named;
  const folder = process.cwd();
  const root = ROOTS.get(folder) ?? projectAround(folder);
  ROOTS.set(folder, root);
  return root;
}

export interface CliProjectContext {
  projectRoot: string;
  config: ProjectConfig;
  paths: IndexStoragePaths;
  /** The index named by SCIP_QUERY_INDEX_DB is read as it is; the project's own is kept up to date. */
  fixedIndex: boolean;
}

let activeCliProjectContext: CliProjectContext | undefined;

export function activateCliProjectContext(context: CliProjectContext | undefined): void {
  activeCliProjectContext = context;
}

export function resolveCliProjectContext(projectRoot = resolveProjectRoot()): CliProjectContext {
  if (activeCliProjectContext?.projectRoot === projectRoot) return activeCliProjectContext;
  const config = loadProjectConfig(projectRoot);
  const paths = resolveIndexStoragePaths(projectRoot, config);
  const dbPath = process.env['SCIP_QUERY_INDEX_DB'];
  return { projectRoot, config, paths: dbPath ? { ...paths, dbPath } : paths, fixedIndex: Boolean(dbPath) };
}

export function openProjectDb(projectRoot: string): ScipDatabase {
  const { config, paths } = resolveCliProjectContext(projectRoot);
  if (!existsSync(paths.dbPath)) throw new Error('There is no index yet. Run: scip-query doctor --rebuild');
  const dbConfig: ScipQueryConfig = {
    dbPath: paths.dbPath,
    projectRoot,
    folder: relative(projectRoot, process.cwd()),
    entryRoots: config.entryRoots,
    suppressions: [...(config.suppressions ?? []), ...readSuppressionDir(projectRoot).suppressions],
    declaredCouplings: config.declaredCouplings,
    architecture: config.architecture,
  };
  return new ScipDatabase(dbConfig);
}

export function withDb<T>(run: (db: ScipDatabase) => T): T {
  return withProjectListingCache(() => {
    const db = openProjectDb(resolveProjectRoot());
    try {
      return run(db);
    } finally {
      db.close();
    }
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
