import { groupBy } from '../domain/group-by.js';
import { getSourceLines } from '../source/source-text.js';
import type { ScipDatabase } from '../storage/db.js';
import type { FileImport } from '../storage/file-imports.js';
import { nameInFile } from '../symbols/symbol-parser.js';
import { documentUses, type DocumentUse } from '../symbols/symbol-references.js';

/** A use of which something is left when the code runs. */
export interface RunningUse extends DocumentUse {
  /** What stands behind the dot, as `member` does in `Class.member`. */
  member: string | null;
  /** It is a member of what `import()` gives, as `late.name` is. */
  isLate: boolean;
  /** It gives a variable another value. */
  isChange: boolean;
}

/** What the import statements on one line bring. */
export interface Brought {
  /** Zero-based, where the path is written. */
  line: number;
  targets: string[];
  /** Symbols it names. */
  names: string[];
  /** `export { name } from` */
  passes: boolean;
  /** `export * from` */
  all: boolean;
}

export interface ModuleUses {
  running: RunningUse[];
  brought: Brought[];
  /** For each file that is imported as a whole, by its symbol, what running code uses of it: `space.member`. */
  members: Map<string, string[]>;
}

/** What the code of a TypeScript or JavaScript file uses, and what its imports bring. */
export function moduleUses(db: ScipDatabase, path: string, imports: readonly FileImport[]): ModuleUses {
  const { id } = db.get<{ id: number }>('SELECT id FROM documents WHERE relative_path = ?', path)!;
  const uses = documentUses(db, id);
  const lines = getSourceLines(db, path);
  const textOf = ({ line }: DocumentUse): string => lines[line] ?? '';
  const running = uses.flatMap((use, at): RunningUse[] => {
    const text = textOf(use);
    if (NOT_RUNNING.has(use.form) || isPath(text, use)) return [];
    const member = memberOf(use, uses[at + 1], text)?.symbol ?? null;
    return [{ ...use, member, isLate: isReachedLate(use, uses[at - 1], text), isChange: isChange(use, text) }];
  });
  const members = new Map<string, string[]>();
  uses.forEach((use, at) => {
    if (use.form !== 'qualifier' || !use.symbol.endsWith('/')) return;
    const member = memberOf(use, uses[at + 1], textOf(use));
    if (!member || member.form === 'type') return;
    const known = members.get(use.symbol);
    if (known) known.push(member.symbol);
    else members.set(use.symbol, [member.symbol]);
  });
  return { running, brought: broughtBy(imports, uses, lines), members };
}

/** A key only names a property, and a qualifier its member. */
const NOT_RUNNING: ReadonlySet<string> = new Set(['type', 'key', 'qualifier', 'import']);

/** Whether a use of a file is the path itself, and not the name that an import gives to the whole. */
const isPath = (text: string, { character }: DocumentUse): boolean =>
  /['"`]/.test(text.slice(Math.max(0, character - 1), character + 1));

const memberOf = (use: DocumentUse, next: DocumentUse | undefined, text: string): DocumentUse | null =>
  next?.line === use.line && isRightBefore(use, next.character, text) ? next : null;

/** Whether only a dot stands between a name and what starts at `character`. */
const isRightBefore = (name: DocumentUse, character: number, text: string): boolean =>
  /^[\w$]+\s*\??\.\s*$/.test(text.slice(name.character, character));

/** A member of a whole import follows when that is there, and not later. A spread `...name` is no member. */
function isReachedLate({ line, character }: DocumentUse, before: DocumentUse | undefined, text: string): boolean {
  if (!/(?:^|[^.])\.\s*$/.test(text.slice(0, character))) return false;
  if (!before?.symbol.endsWith('/') || before.form !== 'qualifier') return true;
  return before.line === line && !isRightBefore(before, character, text);
}

function isChange({ symbol, character }: DocumentUse, text: string): boolean {
  const [before, after] = [text.slice(0, character), text.slice(character + nameInFile(symbol).length)];
  const isGiven =
    /^\s*(?:=(?![=>])|(?:[-+*/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)=|\+\+|--)/.test(after) || /(?:\+\+|--)$/.test(before);
  // `[first, second] = pair`
  return isGiven || /^[^=]*[\]}]\s*=(?![=>])/.test(after);
}

const broughtBy = (imports: readonly FileImport[], uses: readonly DocumentUse[], lines: readonly string[]): Brought[] =>
  [...groupBy(imports, ({ line }) => line)].map(([line, own]) => {
    let start = line;
    while (start > 0 && !/\b(?:import|export|require)\b/.test(lines[start] ?? '')) start -= 1;
    const isNamed = (use: DocumentUse): boolean =>
      (use.form === 'import' || use.form === 'export') &&
      use.line >= start &&
      use.line <= line &&
      !isPath(lines[use.line] ?? '', use);
    return {
      line,
      targets: [...new Set(own.flatMap(({ target }) => target ?? []))],
      names: uses.filter(isNamed).map(({ symbol }) => symbol),
      passes: own.some(({ form }) => form === 'reexport'),
      all: own.some(({ form }) => form === 'reexport-all'),
    };
  });
