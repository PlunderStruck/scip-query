import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { SupportedLanguage } from '../domain/types.js';
import { pathPerLine, runEngineCommand } from '../platform/engine.js';
import type { GlobalSpeaker } from '../storage/index-record.js';

/** Languages the engine in `engine/` indexes itself, without a program from elsewhere. */
const ENGINE_LANGUAGES = ['typescript', 'javascript'] as const satisfies readonly SupportedLanguage[];
type EngineLanguage = (typeof ENGINE_LANGUAGES)[number];

export const isEngineLanguage = (language: SupportedLanguage): language is EngineLanguage =>
  (ENGINE_LANGUAGES as readonly SupportedLanguage[]).includes(language);

export interface EngineRun {
  /** Absolute. */
  root: string;
  /** Files to index, relative to the root. */
  files: Iterable<string>;
  /** Database to create. */
  database: string;
  /** Hash of each document of an earlier index. Documents that would get the same hash are left out. */
  known?: Iterable<{ path: string; hash: number }>;
  /** Look only at these files, given what an index of the whole project said of its speakers. */
  part?: { files: readonly string[]; speakers: readonly GlobalSpeaker[] };
  /** Existing folder for files that hand over the lists. */
  scratch: string;
  signal?: AbortSignal;
}

export interface EngineSummary {
  /** The database holds every document rather than only those that differ from {@link EngineRun.known}. */
  whole: boolean;
  documents: number;
  /** Files read although nobody listed them, such as generated ones another file imports. */
  unlisted: string[];
  /** Known documents that are no longer part of the project. */
  gone: string[];
  /** tsconfig files inside the project, and what they extend. */
  configs: string[];
  /** Files whose declarations reach files that do not import them. */
  speakers: GlobalSpeaker[];
  /** The part cannot be told without the whole project. Nothing was written. */
  beyond: boolean;
  /** Milliseconds. */
  took: number;
}

/** Parse, resolve and write a project into a new index database. */
export async function runEngine({
  root,
  files,
  database,
  known,
  part,
  scratch,
  signal,
}: EngineRun): Promise<EngineSummary> {
  const list = join(scratch, 'files.txt');
  writeFileSync(list, pathPerLine(files));
  const args = ['index', root, list, database];
  if (known) {
    const path = join(scratch, 'known.txt');
    writeFileSync(path, [...known].map((document) => `${document.hash} ${document.path}`).join('\n'));
    args.push('--known', path);
  }
  if (part) {
    const paths = join(scratch, 'part.txt');
    const speakers = join(scratch, 'speakers.json');
    writeFileSync(paths, pathPerLine(part.files));
    writeFileSync(speakers, JSON.stringify(part.speakers));
    args.push('--part', paths, '--speakers', speakers);
  }
  const libs = declarationsOfTypeScript();
  if (libs) args.push('--libs', libs);
  return JSON.parse(await runEngineCommand(args, signal)) as EngineSummary;
}

/** Hash of what other files can learn from each of these; 0 for one that cannot be read. */
export async function readFaces(
  { root, scratch, signal }: Pick<EngineRun, 'root' | 'scratch' | 'signal'>,
  paths: readonly string[],
): Promise<number[]> {
  if (!paths.length) return [];
  const list = join(scratch, 'edited.txt');
  writeFileSync(list, pathPerLine(paths));
  return JSON.parse(await runEngineCommand(['faces', root, list], signal)) as number[];
}

function declarationsOfTypeScript(): string | null {
  try {
    return dirname(createRequire(import.meta.url).resolve('typescript/lib/lib.d.ts'));
  } catch {
    return null;
  }
}
