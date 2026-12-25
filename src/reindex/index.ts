import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { SUPPORTED_LANGUAGES } from '../domain/config-types.js';
import { indexInputMatcher, isSourcePath } from '../domain/project-input.js';
import type { RefreshTrigger, SupportedLanguage } from '../domain/types.js';
import { hardenOwnedCacheTreeIfOwned } from '../platform/cache-layout.js';
import { listProjectFiles } from '../platform/project-listing.js';
import { readProjectFileText } from '../source/project-file-boundary.js';
import {
  INDEX_FORMAT,
  type IndexedFile,
  type IndexedLanguage,
  type IndexRecord,
  type IndexSettings,
  newIndexIdentity,
  writeIndexedFiles,
  writeIndexRecord,
} from '../storage/index-record.js';
import type { DocumentRows } from './document-rows.js';
import { engineVersion, isEngineSource } from '../platform/engine.js';
import { type EngineRun, type EngineSummary, isEngineLanguage, readFaces, runEngine } from './engine.js';
import { documentsToRedo, standsAlone } from './engine-part.js';
import { type ExternalIndexerOutcome, runExternalIndexers } from './external-indexers.js';
import {
  type IndexBacklog,
  indexBacklog,
  type IndexSelection,
  indexSettings,
  isStillPublished,
  packageFolders,
  type PublishedIndex,
  readPublishedIndex,
  resolveLanguages,
} from './index-backlog.js';
import { IndexEditor } from './index-editor.js';
import { acquireIndexLock } from './index-lock.js';
import { copyIndexDatabase, publishIndexDatabase } from './index-store.js';
import { type ExternalLanguage, indexerGroups } from './indexers.js';
import { scipDocuments } from './scip-documents.js';
import { isAsSeen, readFileStates, scanSources, type SeenFile, type SourceScan, statFiles } from './source-scan.js';

export { detectLanguages } from './detect.js';
export { getIndexerConfig, INDEXER_CONFIGS } from './indexers.js';
export { tryInstallIndexer } from './install.js';

export interface ReindexOptions extends IndexSelection {
  projectRoot: string;
  /** Where the index lives. */
  outputDb: string;
  /** Start over even when an index exists. */
  force?: boolean;
  /** Accept an index that lacks some of the languages asked for. */
  allowPartial?: boolean;
  /** Install missing indexers instead of reporting them. */
  installMissing?: boolean;
  /** Run indexers that live in the project's own files. */
  trustProjectTools?: boolean;
  /** Leave languages alone whose indexer took longer than this last time. */
  languageBudgetMs?: number;
  /** External indexers to run at once. */
  indexerConcurrency?: number;
  /** How long to wait for another process that is updating the index. Forever when absent. */
  lockWaitMs?: number;
  /** What a comparison just found out of date. Looked up again when the index changed since. */
  found?: { published: PublishedIndex; backlog: IndexBacklog };
  /** Where other checkouts of the repository keep their indexes. A missing index starts as a copy of the newest. */
  seeds?: () => readonly string[];
  trigger?: RefreshTrigger;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
}

export interface ReindexResult {
  dbPath: string;
  outcome: 'rebuilt' | 'updated' | 'unchanged';
  indexedFiles: number;
  removedFiles: number;
  durationMs: number;
  languages: SupportedLanguage[];
  /** Languages without rows, or with rows older than their sources, and why. */
  skipped: { language: SupportedLanguage; reason: string }[];
}

/** Another process kept the index locked for longer than the caller wanted to wait. */
export class IndexBusyError extends Error {}

/** Passes over files that keep changing while they are indexed. The next command picks up what is left. */
const MAX_PASSES = 3;

/** Bring a project's index up to date, building it when there is none. */
export async function reindex(request: ReindexOptions): Promise<ReindexResult> {
  const started = performance.now();
  // Indexers run in the project's folder, where a relative path would mean something else.
  const options = { ...request, outputDb: resolve(request.outputDb) };
  const cacheDir = dirname(options.outputDb);
  const release = await acquireIndexLock(join(cacheDir, LOCK_FILE), {
    waitMs: options.lockWaitMs,
    signal: options.signal,
    onWait: () => options.onStatus?.('Another process is updating the index. Waiting for it...'),
  });
  if (!release) throw new IndexBusyError(`Another process is still updating the index in ${cacheDir}.`);
  let scratch: string | undefined;
  try {
    removeLeftovers(cacheDir);
    removeSpentJournal(options.outputDb);
    scratch = mkdtempSync(join(cacheDir, SCRATCH_PREFIX));
    const run = new IndexRun(options, scratch, started);
    let pass = await run.first();
    const result = { ...pass };
    for (let count = 1; pass.unsettled && count < MAX_PASSES; count += 1) {
      pass = await run.next();
      result.indexedFiles += pass.indexedFiles;
      result.removedFiles += pass.removedFiles;
      result.languages = pass.languages;
    }
    hardenOwnedCacheTreeIfOwned(options.projectRoot, cacheDir);
    return {
      dbPath: options.outputDb,
      outcome: result.outcome,
      indexedFiles: result.indexedFiles,
      removedFiles: result.removedFiles,
      durationMs: performance.now() - started,
      languages: result.languages.filter(({ failure }) => !failure).map(({ language }) => language),
      skipped: result.languages.flatMap(({ language, failure }) => (failure ? [{ language, reason: failure }] : [])),
    };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    release();
  }
}

const LOCK_FILE = 'update.lock';
const SCRATCH_PREFIX = 'reindex-';

/** Artifacts of versions that kept several copies of the index, and folders of runs that were killed. */
const OBSOLETE = [
  '.scipquery-generations',
  'affected-shadow-latest.json',
  'affected-shadow.jsonl',
  'augment-vue-meta.json',
  'cache-lifecycle.lock',
  'fingerprint-stat-cache.json',
  'git-worktree-context.json',
  'health-report-cache.json',
  'index.lock',
  'index.scip',
  'language-indexes',
  'meta.json',
  'reindex-activity.jsonl',
  'shared-cache.json',
  'watch-activity.json',
  'watch-refresh-requests',
  'watch-state.json',
  'typescript-index',
  'typescript-scip-fragments',
  'typescript-scip-overlays',
  'typescript-semantic',
  'typescript-shard-costs.json',
];

function removeLeftovers(cacheDir: string): void {
  // Only the lock's owner creates scratch folders, so any that exist belong to a run that is gone.
  for (const name of readdirSync(cacheDir))
    if (name.startsWith(SCRATCH_PREFIX) || OBSOLETE.includes(name))
      // The engine of a killed run may still be writing there for a moment.
      rmSync(join(cacheDir, name), { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
}

/** A run killed right after it swapped the index leaves the journal of the old file, its beginning wiped. */
function removeSpentJournal(database: string): void {
  const journal = `${database}-journal`;
  if (existsSync(journal) && !readFileSync(journal)[0]) rmSync(journal);
}

interface Pass {
  outcome: ReindexResult['outcome'];
  indexedFiles: number;
  removedFiles: number;
  languages: IndexedLanguage[];
  /** Files that changed again while they were being indexed. */
  unsettled: number;
}

class IndexRun {
  private readonly root: string;
  private readonly settings: IndexSettings;
  private readonly startedAt = Date.now();

  constructor(
    private readonly options: ReindexOptions,
    private readonly scratch: string,
    private readonly started: number,
  ) {
    this.root = resolve(options.projectRoot);
    this.settings = indexSettings(options);
  }

  async first(): Promise<Pass> {
    const { force, found, outputDb } = this.options;
    if (force) return this.build();
    return found && isStillPublished(outputDb, found.published)
      ? this.refresh(found.published, found.backlog)
      : this.next();
  }

  async next(): Promise<Pass> {
    const published = readPublishedIndex(this.options.outputDb) ?? (await this.seed());
    if (!published) return this.build();
    const { languageBudgetMs, trigger } = this.options;
    const retryFailures = trigger?.kind === 'manual-cli';
    return this.refresh(
      published,
      await indexBacklog(this.root, published, this.settings, { languageBudgetMs, retryFailures }),
    );
  }

  private async seed(): Promise<PublishedIndex | null> {
    const settings = JSON.stringify(this.settings);
    const newest = (this.options.seeds?.() ?? [])
      .flatMap((path) => {
        const record = readPublishedIndex(path)?.record;
        return record && JSON.stringify(record.settings) === settings ? [{ path, updatedAt: record.updatedAt }] : [];
      })
      .reduce<{ path: string; updatedAt: string } | null>(
        (best, candidate) => (best && best.updatedAt >= candidate.updatedAt ? best : candidate),
        null,
      );
    if (!newest) return null;
    this.status(`Starting from the index of another checkout (${dirname(newest.path)})...`);
    const copy = join(this.scratch, 'seed.db');
    await copyIndexDatabase(newest.path, copy);
    await publishIndexDatabase(copy, this.options.outputDb);
    return readPublishedIndex(this.options.outputDb);
  }

  private status(message: string): void {
    this.options.onStatus?.(message);
  }

  /** Index everything into a new file, then swap it in. */
  private async build(): Promise<Pass> {
    const paths = await listProjectFiles(this.root);
    const languages = resolveLanguages(this.root, this.settings, paths);
    this.status(`Indexing ${languages.join(', ')}...`);
    const path = join(this.scratch, 'index.db');
    const matcher = indexInputMatcher(this.settings.languages ?? SUPPORTED_LANGUAGES);
    // Looked at before anybody reads them, so that whatever changes from then on is noticed.
    const seen = statFiles(this.root, [...paths].filter(matcher));
    const external = this.runExternal(indexerGroups(languages, this.root));
    const there = paths.filter((one) => seen.get(one) !== null);
    const engine = this.runEngine(languages, there, path);
    const scan = await scanSources(this.root, new Map(), matcher, paths, seen);
    const { summary, languages: own } = await engine;
    const outcomes = await external;
    const editor = new IndexEditor(path, false);
    try {
      for (const { output, languages: covered } of outcomes)
        if ('file' in output)
          for (const document of this.documentsIn(scan, output.file, covered[0]!)) editor.replace(document);
      const indexed = [...own, ...outcomes.flatMap((outcome) => languagesOf(outcome))];
      this.assertComplete(indexed);
      const unsettled = this.recordFiles(editor.db, scan, scan.files.keys(), inputsOf(summary).engineInputs);
      const indexedFiles = summary.documents + editor.replaced.indexed;
      writeIndexRecord(editor.db, this.record(scan, indexed, inputsOf(summary), indexedFiles, 0));
      editor.finish();
      editor.close();
      await publishIndexDatabase(path, this.options.outputDb);
      return { outcome: 'rebuilt', indexedFiles, removedFiles: 0, languages: indexed, unsettled };
    } finally {
      editor.close();
    }
  }

  /** Replace only the documents that are out of date, in one transaction. */
  private async refresh(published: PublishedIndex, backlog: IndexBacklog): Promise<Pass> {
    const { record } = published;
    const { outputDb } = this.options;
    const { scan } = backlog;
    if (backlog.current)
      return { outcome: 'unchanged', indexedFiles: 0, removedFiles: 0, languages: record.languages, unsettled: 0 };
    const running = this.runExternal(backlog.external);
    const fresh = join(this.scratch, 'fresh.db');
    const listed = [...scan.files.keys()].filter((path) => scan.listed.has(path));
    const engine = backlog.engine === 'nothing' ? null : await this.refreshEngine(published, backlog, listed, fresh);
    const external = await running;
    // With most files different, filling up the new index is less work than changing the old one.
    const whole = engine?.summary.whole === true;
    const editor = new IndexEditor(whole ? fresh : outputDb, !whole);
    try {
      if (whole) editor.adopt(outputDb, 'others');
      else if (engine) {
        editor.adopt(fresh, 'engine');
        for (const path of engine.summary.gone) editor.remove(path);
      }
      const languages = new Map(
        [...record.languages, ...(engine?.languages ?? [])].map((language) => [language.language, language]),
      );
      this.updateExternal(editor, languages, external, backlog);
      for (const path of scan.removed) editor.remove(path);
      const inputs = engine && !engine.redone ? inputsOf(engine.summary) : inputsOf(record);
      const all = external.length > 0 || (engine !== null && !engine.redone);
      const read = all ? [...scan.files.keys()] : [...scan.edited, ...scan.touched, ...(engine?.redone ?? [])];
      const unsettled = this.updateFiles(editor, published, backlog, inputs.engineInputs, read);
      const { indexed, removed } = editor.replaced;
      const indexedFiles = whole ? engine.summary.documents : indexed;
      const changed = whole || indexed > 0 || removed > 0;
      writeIndexRecord(editor.db, {
        ...this.record(scan, [...languages.values()], inputs, indexedFiles, removed),
        // Readers may keep what they worked out for this identity as long as no row changed.
        ...(!changed && { identity: record.identity }),
      });
      editor.finish();
      if (whole) {
        editor.close();
        await publishIndexDatabase(fresh, outputDb);
      }
      return {
        outcome: changed ? 'updated' : 'unchanged',
        indexedFiles,
        removedFiles: removed,
        languages: [...languages.values()],
        unsettled,
      };
    } finally {
      editor.close();
    }
  }

  /** What the other indexers found, and no more of the languages that are gone. */
  private updateExternal(
    editor: IndexEditor,
    languages: Map<SupportedLanguage, IndexedLanguage>,
    external: readonly ExternalIndexerOutcome[],
    { scan, dropped }: IndexBacklog,
  ): void {
    for (const outcome of external) {
      const { output, languages: covered } = outcome;
      if ('file' in output) this.replaceLanguages(editor, covered, this.documentsIn(scan, output.file, covered[0]!));
      for (const language of languagesOf(outcome)) {
        const kept =
          language.failure !== undefined && editor.documentPaths().some(indexInputMatcher([language.language]));
        languages.set(language.language, kept ? { ...language, outdated: true } : language);
      }
    }
    for (const language of dropped) {
      languages.delete(language);
      this.replaceLanguages(editor, [language], []);
    }
  }

  /** Remember the files `read` this time. Returns how many changed again meanwhile. */
  private updateFiles(
    editor: IndexEditor,
    { record, files }: PublishedIndex,
    { scan, postponed }: IndexBacklog,
    engineInputs: readonly string[],
    read: readonly string[],
  ): number {
    // The index still describes these as they were.
    const isPostponed = indexInputMatcher(postponed.flat());
    if (!editor.published)
      writeIndexedFiles(
        editor.db,
        [...files.values()].filter(({ path }) => isPostponed(path)),
      );
    for (const path of scan.removed) if (!isPostponed(path)) editor.forgetFile(path);
    // Nothing reads these any more, such as a JSON file whose import is gone.
    const unread = new Set(record.engineInputs);
    for (const path of engineInputs) unread.delete(path);
    for (const path of unread) editor.forgetFile(path);
    const covered = read.filter((path) => !unread.has(path) && !isPostponed(path));
    return this.recordFiles(editor.db, scan, covered, engineInputs);
  }

  /** Index again what changed, or everything when changes to files reach further than their own rows. */
  private async refreshEngine(
    { record }: PublishedIndex,
    { engine, languages, scan, astray }: IndexBacklog,
    paths: readonly string[],
    database: string,
  ): Promise<EngineOutcome & { redone?: string[] }> {
    const { root, scratch } = this;
    const { signal, outputDb } = this.options;
    const index = new Database(outputDb, { readonly: true });
    try {
      const redo =
        engine === 'files'
          ? await documentsToRedo(root, index, record, scan, astray, (files) =>
              readFaces({ root, scratch, signal }, files),
            )
          : null;
      if (redo) {
        const unlisted = record.unlisted.filter((path) => scan.files.has(path));
        const outcome = await this.runEngine(languages, [...paths.filter(isEngineSource), ...unlisted], database, {
          known: engineDocuments(index, redo),
          part: { files: redo, speakers: record.speakers },
        });
        if (
          !outcome.summary.beyond &&
          !outcome.summary.unlisted.length &&
          partStandsAlone(index, database, redo, scan.removed, record)
        )
          return { ...outcome, redone: redo };
      }
      return await this.runEngine(languages, paths, database, { known: engineDocuments(index) });
    } finally {
      index.close();
    }
  }

  private async runEngine(
    languages: readonly SupportedLanguage[],
    paths: Iterable<string>,
    database: string,
    options: Pick<EngineRun, 'known' | 'part'> = {},
  ): Promise<EngineOutcome> {
    const own = languages.filter(isEngineLanguage);
    const started = performance.now();
    const { root, scratch } = this;
    // Without any file it still creates the tables the other indexers fill.
    // In a fixed order, which decides between files that declare the same thing for everyone.
    const files = own.length ? [...new Set(paths)].filter((path) => isEngineSource(path) || options.part).sort() : [];
    const summary = await runEngine({ root, scratch, files, database, ...options, signal: this.options.signal });
    const durationMs = performance.now() - started;
    return { summary, languages: own.map((language) => ({ language, durationMs })) };
  }

  private runExternal(groups: readonly ExternalLanguage[][]): Promise<ExternalIndexerOutcome[]> {
    if (!groups.length) return Promise.resolve([]);
    const { installMissing = false, trustProjectTools = false, indexerConcurrency, signal } = this.options;
    const running = runExternalIndexers(groups, {
      root: this.root,
      scratch: this.scratch,
      clojureConfigPath: this.settings.clojureConfigPath,
      installMissing,
      trustProjectTools,
      concurrency: indexerConcurrency,
      signal,
      onStatus: (message) => this.status(message),
    });
    // Awaited later, after work that may fail first.
    running.catch(() => {});
    return running;
  }

  /** Swap every document of these languages for the ones a new run of their indexer produced. */
  private replaceLanguages(
    editor: IndexEditor,
    languages: readonly SupportedLanguage[],
    documents: Iterable<DocumentRows>,
  ): void {
    const covers = indexInputMatcher(languages);
    const gone = new Set(editor.documentPaths().filter(covers));
    for (const document of documents) {
      gone.delete(document.path);
      editor.replace(document);
    }
    for (const path of gone) editor.remove(path);
  }

  /** Remember the files that were read as they were then. Returns how many changed again meanwhile. */
  private recordFiles(
    db: Database.Database,
    { files }: SourceScan,
    read: Iterable<string>,
    engineInputs: readonly string[],
  ): number {
    const recorded = new Map<string, IndexedFile>();
    let unsettled = 0;
    const record = ({ fresh, ...file }: SeenFile, holds: boolean): void => {
      if (!holds) unsettled += 1;
      // Without a text the file counts as edited next time, and without times its text is compared.
      recorded.set(file.path, { ...file, ...(fresh && { modified: 0, changed: 0 }), ...(!holds && { hash: null }) });
    };
    for (const path of read) {
      const file = files.get(path);
      if (file) record(file, isAsSeen(this.root, file));
    }
    // What the engine came across itself is seen only now, after it was read.
    const met = engineInputs.filter((path) => !files.has(path));
    for (const file of readFileStates(this.root, met)) record(file, Math.floor(file.changed) <= this.startedAt);
    writeIndexedFiles(db, recorded.values());
    return unsettled;
  }

  /** What another indexer wrote about the project's own files. Some also index build output and installed packages. */
  private documentsIn({ listed, files }: SourceScan, file: string, language: string): Generator<DocumentRows> {
    return scipDocuments(file, language, {
      has: (path) => files.has(path) || (listed.has(path) && !isSourcePath(path)),
      read: (path) => (existsSync(join(this.root, path)) ? readProjectFileText(this.root, path) : ''),
    });
  }

  private assertComplete(languages: readonly IndexedLanguage[]): void {
    const failed = languages.filter(({ failure }) => failure);
    if (!failed.length) return;
    const reasons = failed.map(({ language, failure }) => `  - ${language}: ${failure}`).join('\n');
    if (failed.length === languages.length)
      throw new Error(
        `No language indexers ran successfully. Install at least one indexer for the languages in this project.\n${reasons}`,
      );
    if (this.settings.languages && !this.options.allowPartial)
      throw new Error(
        `Failed to index all required languages. Pass --allow-partial to intentionally write an incomplete index.\n${reasons}`,
      );
    this.status(`Indexed without ${failed.map(({ language }) => language).join(', ')}:\n${reasons}`);
  }

  private record(
    scan: SourceScan,
    languages: IndexedLanguage[],
    inputs: EngineInputs,
    indexedFiles: number,
    removedFiles: number,
  ): IndexRecord {
    return {
      identity: newIndexIdentity(),
      format: INDEX_FORMAT,
      engine: engineVersion(),
      updatedAt: new Date().toISOString(),
      settings: this.settings,
      languages,
      ...inputs,
      packageFolders: packageFolders(this.root, scan.files.keys()),
      lastRefresh: {
        trigger: this.options.trigger ?? { kind: 'unknown' },
        startedAt: new Date(this.startedAt).toISOString(),
        durationMs: performance.now() - this.started,
        indexedFiles,
        removedFiles,
      },
    };
  }
}

interface EngineOutcome {
  summary: EngineSummary;
  languages: IndexedLanguage[];
}

/** What the engine wrote last time for these files, or for all. */
function engineDocuments(index: Database.Database, paths?: readonly string[]): { path: string; hash: number }[] {
  const documents = 'SELECT relative_path AS path, hash FROM documents WHERE hash IS NOT NULL';
  const rows = paths
    ? index.prepare(`${documents} AND relative_path IN (SELECT value FROM json_each(?))`).all(JSON.stringify(paths))
    : index.prepare(documents).all();
  return rows as { path: string; hash: number }[];
}

function partStandsAlone(
  index: Database.Database,
  database: string,
  redone: readonly string[],
  removed: readonly string[],
  record: IndexRecord,
): boolean {
  const part = new Database(database, { readonly: true });
  try {
    return standsAlone(index, part, redone, removed, record);
  } finally {
    part.close();
  }
}

type EngineInputs = Pick<IndexRecord, 'engineInputs' | 'unlisted' | 'speakers'>;

/** What the next refresh has to know about how the engine read the project. */
function inputsOf({ unlisted, speakers, ...told }: EngineSummary | IndexRecord): EngineInputs {
  if ('engineInputs' in told) return { unlisted, speakers, engineInputs: told.engineInputs };
  // Files whose names alone do not show that the engine read them.
  const isInput = indexInputMatcher(['typescript']);
  return { unlisted, speakers, engineInputs: [...unlisted, ...told.configs.filter((path) => !isInput(path))] };
}

const languagesOf = ({ languages, durationMs, output }: ExternalIndexerOutcome): IndexedLanguage[] =>
  languages.map((language) => ({ language, durationMs, ...('failure' in output && { failure: output.failure }) }));
