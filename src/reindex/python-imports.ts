import { posix } from 'node:path';
import type { DocumentImport } from './document-rows.js';
import { importLines } from './name-forms.js';

/**
 * The modules a Python file imports. Its indexer says which symbols a file
 * uses, and a name that a module only passes on from a package leaves no trace
 * of that module.
 */
export function pythonImports(
  path: string,
  lines: readonly string[],
  exists: (path: string) => boolean,
): DocumentImport[] {
  const covered = importLines(path, lines);
  const imports: DocumentImport[] = [];
  for (const line of covered) {
    const start = /^(\s*)(?:from\s+([.\w]+)\s+)?import\b(.*)$/.exec(lines[line]!);
    if (!start) continue;
    const [, indent, from, first] = start as unknown as [string, string, string | undefined, string];
    let names = first;
    for (let next = line + 1; covered.has(next) && !/^\s*(?:from|import)\s/.test(lines[next]!); next++)
      names += ` ${lines[next]}`;
    const named = names
      .replaceAll(/#.*?(?=\s{2}|$)|[()\\]/g, ' ')
      .split(',')
      .map((name) => name.trim().split(/\s/)[0]!)
      .filter((name) => /^[\w.*]+$/.test(name));
    const block = indent === '' ? '' : enclosing(lines, line, indent.length);
    const add = (specifier: string, target: string | null | undefined): void => {
      if (target === undefined) return;
      const form = block.includes('def') ? 'dynamic-import' : 'import';
      imports.push({ line, form, typesOnly: block.includes('TYPE_CHECKING'), specifier, target });
    };
    const find = moduleFinder(path, exists);
    if (from === undefined) for (const module of named) add(module, find(module));
    else {
      const module = find(from);
      const inside = named.map((name) => ({ name, file: name === '*' ? null : find(join(from, name)) }));
      for (const { name, file } of inside) if (file) add(join(from, name), file);
      // `from . import helpers` needs the package itself only for names that are no modules of their own.
      if (inside.length === 0 || inside.some(({ file }) => !file)) add(from, module);
    }
  }
  return imports;
}

const join = (module: string, name: string): string => (module.endsWith('.') ? module + name : `${module}.${name}`);

/** The headings of the blocks around a line, outermost last. */
function enclosing(lines: readonly string[], line: number, indent: number): string {
  let headings = '';
  let inner = indent;
  for (let at = line - 1; at >= 0 && inner > 0; at--) {
    const text = lines[at]!;
    const own = text.length - text.trimStart().length;
    if (text.trim() === '' || own >= inner) continue;
    inner = own;
    headings += /^\s*(?:async\s+)?(def|if\s.*TYPE_CHECKING)\b/.exec(text)?.[1] ?? '';
  }
  return headings;
}

/** Finds the project file a dotted name stands for, `null` for a package and `undefined` for a relative name without one. */
function moduleFinder(path: string, exists: (path: string) => boolean): (module: string) => string | null | undefined {
  const fileOf = (base: string): string | undefined =>
    [`${base}.py`, `${base}.pyi`, `${base}/__init__.py`, `${base}/__init__.pyi`].find((file) => exists(file));
  let root = posix.dirname(path);
  while (root !== '.' && exists(`${root}/__init__.py`)) root = posix.dirname(root);
  return (module) => {
    const dots = /^\.*/.exec(module)![0].length;
    const rest = module.slice(dots).replaceAll('.', '/');
    if (dots > 0) return fileOf(posix.join(posix.dirname(path), '../'.repeat(dots - 1), rest));
    for (const folder of new Set([root, '.', 'src'])) {
      const file = fileOf(posix.join(folder, rest));
      if (file) return file;
    }
    return null;
  };
}
