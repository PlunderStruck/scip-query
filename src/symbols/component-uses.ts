/**
 * Uses in components such as `Card.vue`, which hold code beside markup. No index has them, so their text says what they
 * import and where they name it.
 */
import { escapeRegExp } from '../domain/text-pattern.js';
import type { SymbolMatch } from '../domain/types.js';
import { componentCode } from '../source/component-code.js';
import { readSourceTextUncached } from '../source/source-text.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache, createPerDbValue } from '../storage/per-db-cache.js';
import {
  CODE_ENDING,
  componentImports,
  hasAutoImports,
  importedAs,
  whereTo,
  type Exported,
  type Import,
} from './component-imports.js';
import { leafName } from './symbol-parser.js';

export interface ComponentUse {
  file: string;
  /** Zero-based. */
  line: number;
  /** The line itself, without the space around it. */
  code: string;
  isImport: boolean;
}

const WORD = /[\w$]+/g;
const COMMENT = /^(?:\/\/|\*|\/\*|<!--)/;

/**
 * Around a name that stands for a value or a type. `...items` spreads it, while `list.items`, `{ items: 1 }`,
 * `'items'`, `items-center` and `./items` are something else.
 */
const NO_NAME_BEFORE = String.raw`(?<![\w$/]|\w-|(?<!\.\.)\.)(?<!'(?=[\w$]+'))(?<![{,]\s*(?=[\w$]+\s*:(?!:)))`;
const NO_NAME_AFTER = String.raw`(?![\w$]|-[a-z])`;

const COMPONENTS = createPerDbValue<readonly string[]>();
const CODE = createPerDbCache<string, string>(256);

/** The components of the project. */
export const componentFiles = (db: ScipDatabase): readonly string[] =>
  COMPONENTS.get(db, () =>
    db
      .all<{
        path: string;
      }>(
        "SELECT path FROM project_files WHERE path LIKE '%.vue' OR path LIKE '%.svelte' OR path LIKE '%.astro' ORDER BY path",
      )
      .map(({ path }) => path),
  );

/** Lines of components that name a member of something, as in `store.save()`. Nothing says what of. */
export function componentMembers(db: ScipDatabase, member: string): ComponentUse[] {
  const pattern = new RegExp(`(?<=[\\w$)\\]!?]\\s*\\.)${escapeRegExp(member)}(?![\\w$])`, 'g');
  return componentFiles(db).flatMap((file) => {
    const text = readSourceTextUncached(db, file);
    return text.includes(member) ? linesWith(file, text, componentCode(text).matchAll(pattern), []) : [];
  });
}

/** Where components use what files export, by symbol id. Symbols that none of them uses are left out. */
export function componentUses(
  db: ScipDatabase,
  symbols: readonly Pick<SymbolMatch, 'symbolId'>[],
): Map<number, ComponentUse[]> {
  const result = new Map<number, ComponentUse[]>();
  const files = componentFiles(db);
  const wanted = files.length > 0 ? exportedAmong(db, symbols) : [];
  if (wanted.length === 0) return result;
  const byWord = new Map<string, Exported[]>();
  for (const one of wanted) for (const word of wordsFor(one)) byWord.set(word, [...(byWord.get(word) ?? []), one]);
  for (const file of files) {
    const text = readSourceTextUncached(db, file);
    const words = new Set(Array.from(text.matchAll(WORD), ([word]) => word));
    const near = new Set([...words].flatMap((word) => byWord.get(word) ?? []));
    for (const one of near) {
      const uses = usesIn(db, file, text, one);
      const known = result.get(one.symbolId);
      if (known) known.push(...uses);
      else if (uses.length > 0) result.set(one.symbolId, uses);
    }
  }
  return result;
}

/** Words of which a component that uses an export has at least one: its name, or the end of the path of its file. */
const wordsFor = ({ name, isDefault, file }: Exported): string[] => [
  ...(name ? [name] : []),
  ...(isDefault ? (importedAs(file).match(WORD)?.slice(-1) ?? []) : []),
];

/** Only what a file exports can be used by a component. */
function exportedAmong(db: ScipDatabase, symbols: readonly Pick<SymbolMatch, 'symbolId'>[]): Exported[] {
  const rows = db.all<{ symbolId: number; file: string; exported: number; symbol: string }>(
    `SELECT gs.id AS symbolId, d.relative_path AS file, max(der.exported) AS exported, gs.symbol
       FROM defn_enclosing_ranges der
       JOIN documents d ON d.id = der.document_id
       JOIN global_symbols gs ON gs.id = der.symbol_id
      WHERE der.exported > 0 AND gs.id IN (SELECT value FROM json_each(?))
      GROUP BY gs.id, d.id`,
    JSON.stringify(symbols.map(({ symbolId }) => symbolId)),
  );
  return rows
    .filter(({ file }) => CODE_ENDING.test(file))
    .map(({ symbolId, file, exported, symbol }) => {
      const name = leafName(symbol);
      return { symbolId, symbol, file, name: name === 'default' ? null : name, isDefault: exported === 2 };
    });
}

function usesIn(db: ScipDatabase, component: string, text: string, wanted: Exported): ComponentUse[] {
  const { name } = wanted;
  const imports = componentImports(db, component, text);
  const leading = new Map(imports.map((one) => [one, namesFrom(db, component, one, wanted)]));
  const patterns = [...leading.values()].flat();
  if (patterns.length === 0 && name && hasAutoImports(db, component) && !isKnownIn(text, imports, name))
    patterns.push(isWord(name) ? `${escapeRegExp(name)}(?=\\s*[(<.[])` : escapeRegExp(name));
  if (patterns.length === 0) return [];
  const code = CODE.get(db, component, () => componentCode(text));
  const pattern = new RegExp(`${NO_NAME_BEFORE}(?:${patterns.join('|')})${NO_NAME_AFTER}`, 'g');
  // `import { items as others } from './others'` names something else.
  const elsewhere = imports.filter((one) => leading.get(one)!.length === 0);
  const names = [...code.matchAll(pattern)].filter(({ index }) => !elsewhere.some((one) => isIn(one, index)));
  return linesWith(component, text, names, imports);
}

/** What an import calls an export, as patterns. Nothing when it leads elsewhere. */
function namesFrom(db: ScipDatabase, component: string, { specifier, names }: Import, wanted: Exported): string[] {
  const { name, isDefault } = wanted;
  const whole = names.get('*');
  const byName = name === null ? [] : [names.get(name), whole && `${whole}.${name}`];
  const byDefault = isDefault ? names.get('default') : undefined;
  if (![...byName, byDefault].some(Boolean)) return [];
  const leads = whereTo(db, component, specifier, wanted);
  if (leads === 'elsewhere') return [];
  // What passes on all that a file has leaves out its default.
  return [...byName, leads === 'there' && byDefault]
    .filter((local) => typeof local === 'string')
    .map((local) => local.split('.').map(escapeRegExp).join('\\??\\.'));
}

const isIn = ({ start, end }: Import, index: number): boolean => start <= index && index < end;

function linesWith(
  file: string,
  text: string,
  names: Iterable<RegExpExecArray>,
  imports: readonly Import[],
): ComponentUse[] {
  const uses = new Map<number, ComponentUse>();
  let line = 0;
  let start = 0;
  for (const { index } of names) {
    for (let end = text.indexOf('\n', start); end >= 0 && end < index; end = text.indexOf('\n', start)) {
      start = end + 1;
      line += 1;
    }
    const end = text.indexOf('\n', index);
    const code = text.slice(start, end < 0 ? undefined : end).trim();
    const isImport = imports.some((one) => isIn(one, index));
    if (COMMENT.test(code) || (uses.has(line) && isImport)) continue;
    uses.set(line, { file, line, code, isImport });
  }
  return [...uses.values()];
}

/** `status` may be plain text in a component, which `isHydrated` is not. */
const isWord = (name: string): boolean => /^[A-Za-z]?[a-z]*$/.test(name);

/** Whether a component imports something else by a name, or declares it. */
function isKnownIn(text: string, imports: readonly Import[], name: string): boolean {
  const own = escapeRegExp(name);
  return (
    imports.some(({ names }) => [...names.values()].includes(name)) ||
    new RegExp(`\\b(?:function|const|let|var|class)\\s+(?:${own}\\b|[{[][^=]*(?<![\\w$])${own}(?![\\w$])[^=]*=)`).test(
      text,
    )
  );
}
