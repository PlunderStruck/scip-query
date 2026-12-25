import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { reindex, type ReindexResult } from '../../src/reindex/index.js';
import type { ScipQueryConfig } from '../../src/domain/types.js';
import { indexBacklog, indexSettings, readPublishedIndex } from '../../src/reindex/index-backlog.js';
import { ScipDatabase } from '../../src/storage/db.js';

/** Text of each file, by its path in the project. */
export type Files = Readonly<Record<string, string>>;

/** The settings of a test project, with others in place of the usual ones. */
export const tsconfig = (options: object = {}): string =>
  JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      moduleDetection: 'force',
      jsx: 'preserve',
      allowJs: true,
      strict: true,
      noEmit: true,
      types: [],
      ...options,
    },
  });

/** A project in a folder of its own, with its index beside it. */
export class TestProject {
  readonly #folder = mkdtempSync(join(tmpdir(), 'scip-query-test-'));
  readonly root: string;
  readonly cache = join(this.#folder, 'cache');
  readonly home = join(this.#folder, 'home');
  readonly database = join(this.cache, 'index.db');
  #files: Files = {};

  constructor(files: Files) {
    this.root = join(this.#folder, 'project');
    // Many people work in a folder that is a link to another one.
    if (Object.keys(files).length % 2) {
      mkdirSync(join(this.#folder, 'elsewhere'));
      symlinkSync(join(this.#folder, 'elsewhere'), this.root, 'junction');
    } else mkdirSync(this.root);
    mkdirSync(this.cache, { recursive: true });
    mkdirSync(this.home);
    this.write({ 'tsconfig.json': tsconfig(), 'package.json': '{"name":"example","type":"module"}', ...files });
  }

  write(files: Files): void {
    for (const [path, text] of Object.entries(files)) {
      const place = join(this.root, path);
      mkdirSync(dirname(place), { recursive: true });
      writeFileSync(place, text);
    }
    this.#files = { ...this.#files, ...files };
  }

  remove(path: string): void {
    rmSync(join(this.root, path));
    const { [path]: _, ...rest } = this.#files;
    this.#files = rest;
  }

  /** Text of every file, as last written. */
  files(): Files {
    return { ...this.#files };
  }

  /** Turn these files into the whole project, writing and removing as little as possible. */
  become(files: Files): void {
    const before = this.#files;
    for (const path of Object.keys(before)) if (!(path in files)) this.remove(path);
    this.write(Object.fromEntries(Object.entries(files).filter(([path, text]) => before[path] !== text)));
  }

  index(options: { force?: boolean; database?: string } = {}): Promise<ReindexResult> {
    const { database = this.database, force } = options;
    mkdirSync(dirname(database), { recursive: true });
    return reindex({ projectRoot: this.root, outputDb: database, force });
  }

  /** What the next command would do to the index before it answers. */
  async outOfDate(): Promise<string[]> {
    const { engine, astray, external, dropped } = await indexBacklog(
      this.root,
      readPublishedIndex(this.database)!,
      indexSettings({}),
    );
    return [...(engine === 'nothing' ? [] : [engine]), ...astray, ...external.flat(), ...dropped];
  }

  open(config: Partial<ScipQueryConfig> = {}): ScipDatabase {
    return new ScipDatabase({ projectRoot: this.root, dbPath: this.database, ...config });
  }

  git(...args: string[]): string {
    const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
    return execFileSync('git', [...identity, ...args], { cwd: this.root, encoding: 'utf8', stdio: 'pipe' });
  }

  commitAll(): void {
    this.git('init', '-q');
    this.git('add', '-A');
    this.git('commit', '-qm', 'start');
  }

  delete(): Promise<void> {
    return rm(this.#folder, { recursive: true, force: true });
  }
}

/** Index a project, look at it and clean up. */
export async function withProject<T>(
  files: Files,
  look: (db: ScipDatabase, project: TestProject) => T | Promise<T>,
  prepare?: (project: TestProject) => void,
): Promise<T> {
  const project = new TestProject(files);
  try {
    prepare?.(project);
    await project.index();
    const outOfDate = await project.outOfDate();
    if (outOfDate.length > 0) throw new Error(`A new index is out of date already: ${outOfDate.join(', ')}`);
    const db = project.open();
    try {
      return await look(db, project);
    } finally {
      db.close();
    }
  } finally {
    await project.delete();
  }
}
