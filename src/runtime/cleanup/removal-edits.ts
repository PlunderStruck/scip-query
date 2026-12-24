/** What taking out unused code does to each file, import and export lists of the files that stay included. */
import { join } from 'node:path';
import { groupBy } from '../../domain/group-by.js';
import type { Removable } from '../../queries/cleanup/removable.js';
import type { SourceRange } from '../../queries/cleanup/unused.js';
import { readTextFileWithinLimit, SOURCE_ARTIFACT_MAX_BYTES } from '../../platform/bounded-file.js';
import type { ScipDatabase } from '../../storage/db.js';
import { importsInto, namedFilePairs } from '../../storage/file-imports.js';
import { fileOccurrences } from '../../storage/scip-occurrences.js';
import { leafName } from '../../symbols/symbol-parser.js';
import { type FileEdits, loadsToKeep } from './kept-loads.js';
import { withoutLines } from './line-removal.js';
import { canLose } from './module-syntax.js';
import { onlyLoading, lostImports, withoutCuts } from './source-removal.js';

const PARSED = /\.[cm]?[jt]sx?$/;

export function removalEdits(db: ScipDatabase, plan: Removable): FileEdits {
  const edits = editsKeeping(db, plan, new Map());
  const loads = loadsToKeep(db, edits, new Set(plan.files.map(({ file }) => file)), (file) => read(db, file));
  return loads.size === 0 ? edits : editsKeeping(db, plan, loads);
}

/** `loads` are module paths that a file has to go on loading. */
function editsKeeping(db: ScipDatabase, plan: Removable, loads: ReadonlyMap<string, ReadonlySet<string>>): FileEdits {
  const edits: FileEdits = new Map(
    plan.files.map(({ file }) => {
      const kept = loads.get(file);
      return [file, kept ? onlyLoading(file, read(db, file), kept) : null];
    }),
  );
  const gone = goneSymbols(db, plan);
  const declared = declarationRanges(db, plan);
  for (const [file, own] of groupBy(plan.declarations, ({ file }) => file))
    if (!PARSED.test(file)) edits.set(file, withoutLines(read(db, file), own));

  const rewrite = (file: string, modules: ReadonlySet<string>): void => {
    const text = read(db, file);
    const names = (fileOccurrences(db, file) ?? [])
      .filter(({ form, symbol }) => (form === 'import' || form === 'export') && gone.has(symbol))
      .map(({ startLine, startChar }) => ({ line: startLine, char: startChar }));
    const { rest, isEmpty } = withoutCuts(file, text, {
      declarations: declared.get(file) ?? [],
      names,
      modules,
      loads: loads.get(file) ?? new Set(),
    });
    if (rest !== text) edits.set(file, isEmpty && canGo(file) ? null : rest);
  };
  // Not even empty can a file go that something loads by its path.
  const byPath = groupBy(namedFilePairs(db), ({ to }) => to);
  const canGo = (file: string): boolean =>
    (byPath.get(file) ?? []).every(({ from }) => edits.get(from) === null) &&
    [...groupBy(importsInto(db, [file]), (one) => one.file)].every(
      ([user, uses]) =>
        edits.get(user) === null || canLose(user, read(db, user), new Set(uses.map(({ specifier }) => specifier))),
    );
  const modules = new Map<string, Set<string>>();
  let waiting = new Set([...declared.keys(), ...filesNaming(db, [...gone])]);
  // Taking the last name out of a barrel deletes it, which in turn touches the files that import the barrel.
  const files = plan.files.map(({ file }) => file);
  for (let deleted = files.filter((file) => edits.get(file) === null); deleted.length > 0 || waiting.size > 0; ) {
    for (const { file, specifier } of importsInto(db, deleted)) {
      modules.set(file, (modules.get(file) ?? new Set()).add(specifier));
      waiting.add(file);
    }
    const kept = [...waiting].filter((file) => PARSED.test(file) && edits.get(file) !== null);
    waiting = new Set();
    for (const file of kept) rewrite(file, modules.get(file) ?? new Set());
    deleted = kept.filter((file) => edits.get(file) === null);
  }
  return edits;
}

/** Names that leave the project with the plan, and what the edited files called them. */
export const goneNames = (db: ScipDatabase, plan: Removable, edits: FileEdits): Set<string> =>
  new Set([
    ...[...goneSymbols(db, plan)].map((symbol) => leafName(symbol).replace(/^`|`$/g, '')),
    ...[...edits].flatMap(([file, text]) =>
      text !== null && PARSED.test(file) ? lostImports(file, read(db, file), text) : [],
    ),
  ]);

/**
 * The files the edits can break: the edited ones, and those that import from
 * them, over any number of `export * from`, and hold a gone name that was
 * there. It goes by text, so as not to depend on the index being right.
 */
export function filesAtRisk(db: ScipDatabase, edits: FileEdits, gone: ReadonlySet<string>): string[] {
  const atRisk = new Set(edits.keys());
  const passed = new Set<string>();
  const queue = [...edits].map(([file, text]) => {
    const rest = new Set(words(text ?? ''));
    return { file, lost: new Set(words(read(db, file)).filter((word) => gone.has(word) && !rest.has(word))) };
  });
  const texts = new Map<string, readonly string[]>();
  const wordsOf = (file: string): readonly string[] => {
    const known = texts.get(file) ?? words(read(db, file)).filter((word) => gone.has(word));
    texts.set(file, known);
    return known;
  };
  const importers = groupBy(importsInto(db, [...edits.keys()]), ({ target }) => target!);
  for (let next = queue.pop(); next; next = queue.pop()) {
    const { file: source, lost } = next;
    const isDeleted = edits.get(source) === null;
    if (lost.size === 0 && !isDeleted) continue;
    for (const { file, form } of importers.get(source) ?? importsInto(db, [source])) {
      if (form === 'reexport-all' && !passed.has(`${source} ${file}`)) queue.push({ file, lost });
      passed.add(`${source} ${file}`);
      if (isDeleted || wordsOf(file).some((word) => lost.has(word))) atRisk.add(file);
    }
  }
  return [...atRisk];
}

const words = (text: string): string[] => text.match(/[\w$]+/g) ?? [];

const read = (db: ScipDatabase, file: string): string =>
  readTextFileWithinLimit(join(db.config.projectRoot, file), {
    maxBytes: SOURCE_ARTIFACT_MAX_BYTES,
    inputKind: 'source file',
  });

/** Removed declarations and everything removed files export. */
function goneSymbols(db: ScipDatabase, plan: Removable): Set<string> {
  const inFiles = db.all<{ symbol: string }>(
    `SELECT DISTINCT g.symbol FROM json_each(?) file
       JOIN documents d ON d.relative_path = file.value
       JOIN defn_enclosing_ranges r ON r.document_id = d.id AND r.exported > 0
       JOIN global_symbols g ON g.id = r.symbol_id`,
    JSON.stringify(plan.files.map(({ file }) => file)),
  );
  return new Set([...plan.declarations, ...inFiles].map(({ symbol }) => symbol));
}

function declarationRanges(db: ScipDatabase, plan: Removable): Map<string, SourceRange[]> {
  const ranges = new Map<string, SourceRange[]>();
  for (const { file, ...range } of db.all<SourceRange & { file: string }>(
    `SELECT d.relative_path AS file, r.start_line AS startLine, r.start_char AS startChar, r.end_line AS endLine, r.end_char AS endChar
       FROM json_each(?) id
       JOIN defn_enclosing_ranges r ON r.symbol_id = id.value
       JOIN documents d ON d.id = r.document_id`,
    JSON.stringify(plan.declarations.map(({ symbolId }) => symbolId)),
  )) {
    const known = ranges.get(file);
    if (known) known.push(range);
    else ranges.set(file, [range]);
  }
  return ranges;
}

function filesNaming(db: ScipDatabase, symbols: readonly string[]): string[] {
  return db
    .all<{ file: string }>(
      `SELECT DISTINCT d.relative_path AS file FROM json_each(?) name
         JOIN global_symbols g ON g.symbol = name.value
         JOIN mentions m ON m.symbol_id = g.id AND m.role != 1
         JOIN chunks c ON c.id = m.chunk_id
         JOIN documents d ON d.id = c.document_id`,
      JSON.stringify(symbols),
    )
    .map(({ file }) => file);
}
