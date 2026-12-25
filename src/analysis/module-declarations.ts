import type { ScipDatabase } from '../storage/db.js';
import { getSourceLines } from '../source/source-text.js';

/** A declaration at the top of a file, or a static member of a class there. */
export interface ModuleDeclaration {
  symbol: string;
  /** A name in `const { a, b } = load()` is `unpacked`: it cannot stand anywhere without the others. */
  kind: 'type' | 'variable' | 'unpacked' | 'other';
  /** The class that a static member is of. */
  memberOf: ModuleDeclaration | null;
  exported: boolean;
  /** Zero-based, with the end line included and the end character not. */
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
}

type Row = Omit<ModuleDeclaration, 'kind' | 'memberOf' | 'exported'> & { documentation: string; exported: number };

/** What a TypeScript or JavaScript file declares, in the order of its text. */
export function moduleDeclarations(db: ScipDatabase, path: string): ModuleDeclaration[] {
  const lines = getSourceLines(db, path);
  const found: ModuleDeclaration[] = [];
  let around: (ModuleDeclaration & { isClass: boolean }) | undefined;
  for (const { documentation, exported, ...row } of declarationRows(db, path)) {
    const isInside = around !== undefined && startsIn(row, around);
    if (isInside && !(around!.isClass && isStaticMember(row, around!, lines))) continue;
    const declaration = {
      ...row,
      kind: kindOf(row, documentation, lines),
      memberOf: isInside ? around! : null,
      exported: exported > 0,
      isClass: documentation.startsWith('```ts\nclass '),
    };
    found.push(declaration);
    if (!isInside && declaration.kind !== 'unpacked') around = declaration;
  }
  return found;
}

const declarationRows = (db: ScipDatabase, path: string): Row[] =>
  db.all<Row>(
    `SELECT g.symbol, ifnull(g.documentation, '') AS documentation, r.exported,
            r.start_line AS startLine, r.start_char AS startChar, r.end_line AS endLine, r.end_char AS endChar
       FROM documents d JOIN defn_enclosing_ranges r ON r.document_id = d.id JOIN global_symbols g ON g.id = r.symbol_id
      WHERE d.relative_path = ? AND g.id != d.symbol_id
      ORDER BY r.start_line, r.start_char, r.end_line DESC, r.end_char DESC`,
    path,
  );

type Stretch = Pick<ModuleDeclaration, 'symbol' | 'startLine' | 'startChar' | 'endLine' | 'endChar'>;

const startsIn = (row: Stretch, { endLine, endChar }: Stretch): boolean =>
  row.startLine < endLine || (row.startLine === endLine && row.startChar < endChar);

function kindOf(row: Stretch, documentation: string, lines: readonly string[]): ModuleDeclaration['kind'] {
  // `declare module 'package'` adds types to it.
  if (/^```ts\n(?:interface|type) /.test(documentation) || /`['"][^`]*`\/$/.test(row.symbol)) return 'type';
  const [, keyword] = /^```ts\n(const|let|var) /.exec(documentation) ?? [];
  if (keyword && isUnpacked(row, lines)) return 'unpacked';
  return keyword === 'let' || keyword === 'var' ? 'variable' : 'other';
}

/** Whether only a name of the statement is there, and what keeps the names together opens before it. */
function isUnpacked({ startLine, startChar }: Stretch, lines: readonly string[]): boolean {
  if (/^(?:export|declare|const|let|var)\b/.test((lines[startLine] ?? '').slice(startChar))) return false;
  for (let line = startLine; line >= 0; line--) {
    const text = line === startLine ? lines[line]!.slice(0, startChar) : lines[line]!;
    const keyword = [...text.matchAll(/\b(?:const|let|var)\b(\s*[[{])?/g)].at(-1);
    if (keyword) return keyword[1] !== undefined;
  }
  return false;
}

/** What a class member adds to the symbol of its class. */
const MEMBER = /^(?:`[^`]*`|[\w$]+)(?:\(\+?\d*\))?\.$/;
const STATIC = /^(?:(?:public|private|protected|override|readonly|async)\s+)*static\b/;

const isStaticMember = (row: Stretch, { symbol }: Stretch, lines: readonly string[]): boolean =>
  row.symbol.startsWith(symbol) &&
  MEMBER.test(row.symbol.slice(symbol.length)) &&
  STATIC.test((lines[row.startLine] ?? '').slice(row.startChar));
