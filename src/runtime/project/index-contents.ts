import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { isComponent, LANGUAGE_SOURCE_EXTENSIONS } from '../../domain/project-input.js';
import type { SupportedLanguage } from '../../domain/types.js';
import type { ScipDatabase } from '../../storage/db.js';
import { withDb } from './cli-context.js';
import type { IndexFreshness } from './index-freshness.js';

export interface IndexContents {
  path: string;
  bytes: number;
  files: number;
  symbols: number;
  /** Source files of an indexed language that its indexer said nothing about. */
  leftOut: { language: SupportedLanguage; files: string[]; of: number }[];
  /** Files such as `Card.vue`. Only their text is searched, when somebody asks who uses something. */
  components: number;
}

export const indexContents = (path: string, freshness: IndexFreshness): IndexContents =>
  withDb((db) => contentsOf(db, path, freshness));

const contentsOf = (db: ScipDatabase, path: string, { incomplete = [] }: IndexFreshness): IndexContents => {
  const failed = new Set(incomplete.map(({ language }) => language));
  const indexed = db.all<{ language: SupportedLanguage; files: number }>(
    'SELECT language, count(*) AS files FROM documents GROUP BY language',
  );
  const without = db
    .all<{ path: string }>('SELECT path FROM project_files WHERE path NOT IN (SELECT relative_path FROM documents)')
    .map(({ path }) => path);
  return {
    path,
    bytes: statSync(path).size,
    ...db.get<{ symbols: number; files: number }>(
      'SELECT (SELECT count(*) FROM global_symbols) AS symbols, (SELECT count(*) FROM documents) AS files',
    )!,
    components: without.filter(isComponent).length,
    leftOut: indexed.flatMap(({ language, files: known }) => {
      const files = without.filter(
        (path) => !isComponent(path) && LANGUAGE_SOURCE_EXTENSIONS[language]?.includes(extname(path).toLowerCase()),
      );
      return files.length > 0 && !failed.has(language) ? [{ language, files, of: known + files.length }] : [];
    }),
  };
};
