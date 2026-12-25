import { execFileSync } from 'node:child_process';
import { groupBy } from '../../domain/group-by.js';
import type { IndexedDefinition } from '../../domain/types.js';
import type { ScipDatabase } from '../../storage/db.js';
import { functionsIn } from '../../storage/function-rows.js';
import { componentUses } from '../../symbols/component-uses.js';
import { getDefinitionsForFile } from '../../symbols/definition-catalog.js';
import { dispatchDeclarations } from '../../symbols/dispatch-declarations.js';
import { isModuleLikeSymbol, nameInFile } from '../../symbols/symbol-parser.js';
import { referencingFiles } from '../../symbols/symbol-references.js';

/** An unchanged file that uses something the change touched. */
export interface AffectedFile {
  file: string;
  /** What it uses of that. */
  uses: string[];
  /** The same through a member of an interface or a base class, behind which something else may stand. */
  mayUse: string[];
}

/** Zero-based, both ends included. */
interface LineRange {
  start: number;
  end: number;
}

/**
 * Who uses the declarations that a change touched in the judged files. `changedFunctions` are those whose code differs,
 * by symbol id, because lines alone would also count comments and layout.
 */
export function affectedFiles(
  db: ScipDatabase,
  commit: string,
  { judged, all }: { judged: readonly string[]; all: readonly string[] },
  changedFunctions: ReadonlySet<number>,
): AffectedFile[] {
  const lines = changedLines(db.config.projectRoot, commit);
  const functions = new Set(functionsIn(db, judged).flatMap(({ symbolId }) => symbolId ?? []));
  const touched = judged.flatMap((file) =>
    touchedIn(getDefinitionsForFile(db, file), lines.get(file), ({ symbolId }) =>
      functions.has(symbolId) ? changedFunctions.has(symbolId) : null,
    ),
  );
  const above = dispatchDeclarations(db, touched);
  const users = referencingFiles(db, [...touched, ...[...above.values()].flat()]);
  const isChanged = new Set(all);
  const found = new Map<string, { uses: Set<string>; mayUse: Set<string> }>();
  const inComponents = componentUses(db, touched);
  const add = (kind: 'uses' | 'mayUse', symbolId: number, name: string): void => {
    for (const file of [...(users.get(symbolId) ?? []), ...(inComponents.get(symbolId) ?? []).map((use) => use.file)]) {
      if (isChanged.has(file)) continue;
      const known = found.get(file) ?? { uses: new Set(), mayUse: new Set() };
      known[kind].add(name);
      found.set(file, known);
    }
  };
  for (const { symbolId, symbol } of touched) {
    add('uses', symbolId, nameInFile(symbol));
    for (const base of above.get(symbolId) ?? []) add('mayUse', base.symbolId, nameInFile(symbol));
  }
  return [...found]
    .map(([file, { uses, mayUse }]) => ({
      file,
      uses: [...uses],
      mayUse: [...mayUse].filter((name) => !uses.has(name)),
    }))
    .sort((left, right) => (left.file < right.file ? -1 : 1));
}

/**
 * Declarations with a changed line of their own. Members of a class or an object with functions answer for
 * themselves, while an interface or a type changes as a whole. Without line ranges everything in the file is new.
 */
function touchedIn(
  definitions: readonly IndexedDefinition[],
  ranges: readonly LineRange[] | undefined,
  functionChanged: (definition: IndexedDefinition) => boolean | null,
): IndexedDefinition[] {
  const types = new Set(
    definitions.filter(({ symbol, documentation }) => symbol.endsWith('#') && !isClass(documentation)).map(symbolOf),
  );
  const candidates = definitions.filter(
    ({ symbol }) =>
      !isModuleLikeSymbol(symbol) && !types.has(symbol.slice(0, symbol.lastIndexOf('#', symbol.length - 2) + 1)),
  );
  return candidates.filter((one) => {
    const changed = functionChanged(one);
    if (changed !== null) return changed;
    if (!ranges) return true;
    const inside = candidates.filter((other) => other !== one && holds(one, other));
    return ranges.some(({ start, end }) => {
      for (let line = Math.max(start, one.startLine); line <= Math.min(end, one.endLine); line++)
        if (!inside.some(({ startLine, endLine }) => startLine <= line && line <= endLine)) return true;
      return false;
    });
  });
}

const symbolOf = ({ symbol }: IndexedDefinition): string => symbol;
const isClass = (documentation: string | null): boolean => documentation?.startsWith('```ts\nclass ') === true;

const holds = (outer: IndexedDefinition, inner: IndexedDefinition): boolean =>
  outer.startLine <= inner.startLine &&
  inner.endLine <= outer.endLine &&
  (outer.startLine < inner.startLine || inner.endLine < outer.endLine);

/** Lines that differ from the commit, by file. After a removal it is the line before the gap. */
function changedLines(projectRoot: string, commit: string): Map<string, LineRange[]> {
  const patch = execFileSync(
    'git',
    ['-c', 'core.quotePath=false', 'diff', '--relative', '--no-renames', '--no-ext-diff', '--unified=0', commit, '--'],
    { cwd: projectRoot, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const ranges: { file: string; range: LineRange }[] = [];
  let file: string | null = null;
  // Lines of the files themselves follow each heading, and one of them can look like a heading too.
  let content = 0;
  for (const line of patch.split('\n')) {
    if (content > 0) {
      if (/^[-+]/.test(line)) content -= 1;
      continue;
    }
    // A name in quotes has characters no source file has. All of such a file then counts as changed.
    if (line.startsWith('+++ ')) file = /^\+\+\+ b\/(.*?)\t?$/.exec(line)?.[1] ?? null;
    const [, removed = '1', at, added = '1'] = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line) ?? [];
    if (at === undefined) continue;
    content = Number(removed) + Number(added);
    const start = Math.max(0, Number(at) - 1);
    if (file) ranges.push({ file, range: { start, end: start + Math.max(1, Number(added)) - 1 } });
  }
  return new Map([...groupBy(ranges, (one) => one.file)].map(([name, own]) => [name, own.map(({ range }) => range)]));
}
