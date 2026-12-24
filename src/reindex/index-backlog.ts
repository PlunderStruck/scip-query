import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SUPPORTED_LANGUAGES } from '../domain/config-types.js';
import { indexInputMatcher } from '../domain/project-input.js';
import type { SupportedLanguage } from '../domain/types.js';
import {
  INDEX_FORMAT,
  type IndexedFile,
  type IndexRecord,
  type IndexSettings,
  readIndexedFiles,
  readIndexRecord,
} from '../storage/index-record.js';
import { openIndexForReading } from '../storage/open-index.js';
import { detectLanguages } from './detect.js';
import { engineVersion, isEngineSource } from '../platform/engine.js';
import { isEngineLanguage } from './engine.js';
import { type ExternalLanguage, indexerGroups } from './indexers.js';
import { scanSources, type SourceScan } from './source-scan.js';

/** An index and the state of the project it describes. */
export interface PublishedIndex {
  record: IndexRecord;
  files: Map<string, IndexedFile>;
  probes: ImportProbe[];
}

/** What the disk had where an import of a document found no code: paths after `+` were there, those after `-` not. */
interface ImportProbe {
  document: string;
  paths: string;
}

/** `null` when there is no index, or one this version cannot update. */
export function readPublishedIndex(path: string): PublishedIndex | null {
  if (!existsSync(path)) return null;
  let db;
  try {
    db = openIndexForReading(path);
    db.exec('BEGIN');
    const record = readIndexRecord(db);
    if (record?.format !== INDEX_FORMAT || record.engine !== engineVersion()) return null;
    const probes = db
      .prepare(
        `SELECT DISTINCT relative_path AS document, probed AS paths FROM imports JOIN documents ON documents.id = document_id
          WHERE probed IS NOT NULL`,
      )
      .all() as ImportProbe[];
    return { record, files: readIndexedFiles(db), probes };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Whether nobody replaced or updated the index since it was read. */
export function isStillPublished(path: string, { record }: PublishedIndex): boolean {
  let db;
  try {
    db = openIndexForReading(path);
    return readIndexRecord(db)?.updatedAt === record.updatedAt;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/** What part of a project to index. */
export interface IndexSelection {
  /** Index only these languages instead of the ones detected. */
  languages?: readonly SupportedLanguage[];
  /** scip-clojure config, relative to the project unless absolute. */
  clojureConfigPath?: string;
}

export function indexSettings(options: IndexSelection): IndexSettings {
  return {
    languages: options.languages?.length ? [...options.languages].sort() : null,
    clojureConfigPath: options.clojureConfigPath ?? null,
  };
}

/** What has to be done for an index to match its project again. */
export interface IndexBacklog {
  /** Nothing is out of date. */
  current: boolean;
  scan: SourceScan;
  languages: SupportedLanguage[];
  /** What the engine has to look at: `files` when nothing but the text of files it indexes changed. */
  engine: 'nothing' | 'files' | 'everything';
  /** Documents with an import of something that came or went, though no input of the index did. */
  astray: string[];
  /** Languages whose files changed, by the indexer that covers them. */
  external: ExternalLanguage[][];
  /** The same, but left for an explicit reindex because the indexer is slow. */
  postponed: ExternalLanguage[][];
  /** The project no longer has files of these languages. */
  dropped: SupportedLanguage[];
}

/** Compare a project with its index. */
export async function indexBacklog(
  root: string,
  { record, files, probes }: PublishedIndex,
  settings: IndexSettings,
  { languageBudgetMs = Infinity, retryFailures = false } = {},
): Promise<IndexBacklog> {
  // With languages detected rather than chosen, the first file of any language counts.
  const scan = await scanSources(root, files, indexInputMatcher(settings.languages ?? SUPPORTED_LANGUAGES));
  const moved = [...scan.edited, ...scan.removed];
  const known = record.languages.map(({ language }) => language);
  const settingsChanged = JSON.stringify(settings) !== JSON.stringify(record.settings);
  const filesCameOrWent = scan.removed.length > 0 || scan.edited.some((path) => !files.has(path));
  const languages =
    settingsChanged || (filesCameOrWent && !settings.languages)
      ? resolveLanguages(root, settings, scan.files.keys())
      : known;
  const recorded = new Map(record.languages.map((language) => [language.language, language]));
  const isStale = (group: readonly SupportedLanguage[]) =>
    settingsChanged ||
    group.some((language) => !recorded.has(language) || (retryFailures && recorded.get(language)!.failure)) ||
    moved.some(indexInputMatcher(group));
  const own = languages.filter(isEngineLanguage);
  const stale = indexerGroups(languages, root).filter(isStale);
  const isSlow = (group: readonly SupportedLanguage[]) =>
    group.some((language) => (recorded.get(language)?.durationMs ?? 0) > languageBudgetMs);
  const astray = [...new Set(probes.filter((probe) => !stillHolds(root, probe)).map(({ document }) => document))];
  const reachesAll =
    settingsChanged ||
    own.some((language) => !recorded.has(language)) ||
    JSON.stringify(packageFolders(root, scan.files.keys())) !== JSON.stringify(record.packageFolders);
  const backlog: Omit<IndexBacklog, 'current'> = {
    scan,
    languages,
    engine: own.length === 0 ? 'nothing' : reachesAll ? 'everything' : engineWork(record, own, moved, astray),
    astray,
    external: stale.filter((group) => !isSlow(group)),
    postponed: stale.filter(isSlow),
    dropped: known.filter((language) => !languages.includes(language)),
  };
  return {
    ...backlog,
    current:
      backlog.engine === 'nothing' && !backlog.external.length && !backlog.dropped.length && !scan.touched.length,
  };
}

function engineWork(
  { unlisted, engineInputs }: IndexRecord,
  languages: readonly SupportedLanguage[],
  moved: readonly string[],
  astray: readonly string[],
): IndexBacklog['engine'] {
  const documents = new Set(unlisted);
  const configs = new Set(engineInputs.filter((path) => !documents.has(path)));
  const isInput = indexInputMatcher(languages);
  if (moved.some((path) => configs.has(path) || (isInput(path) && !isEngineSource(path)))) return 'everything';
  return astray.length > 0 || moved.some((path) => isEngineSource(path) || documents.has(path)) ? 'files' : 'nothing';
}

const stillHolds = (root: string, { paths }: ImportProbe): boolean =>
  paths.split('\n').every((line) => !line || existsSync(resolve(root, line.slice(1))) === line.startsWith('+'));

/** `paths` are the project's files, or at least every one an index could be about. */
export function resolveLanguages(root: string, settings: IndexSettings, paths: Iterable<string>): SupportedLanguage[] {
  const languages = settings.languages ?? detectLanguages(root, paths);
  if (!languages.length)
    throw new Error(
      'No supported languages detected in this project. Looked for: tsconfig.json, Cargo.toml, go.mod, pyproject.toml, etc.',
    );
  return languages;
}

/** What package managers write last, beside the folder itself. */
const INSTALL_MARKERS = ['.package-lock.json', '.modules.yaml', '.yarn-state.yml', '.yarn-integrity', '@types'];

/** When the packages installed for each package.json last changed. */
export function packageFolders(root: string, paths: Iterable<string>): Record<string, number> {
  const folders = new Set(['.']);
  for (const path of paths) if (path.endsWith('/package.json')) folders.add(dirname(path));
  const changed = (path: string) => statSync(join(root, path), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return Object.fromEntries(
    [...folders].sort().flatMap((folder): [string, number][] => {
      const installed = join(folder, 'node_modules');
      const latest = changed(installed);
      if (!latest) return [];
      return [[installed, Math.max(latest, ...INSTALL_MARKERS.map((marker) => changed(join(installed, marker))))]];
    }),
  );
}
