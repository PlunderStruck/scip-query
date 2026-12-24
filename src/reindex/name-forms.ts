import { extensionOf } from '../domain/path-normalization.js';
import { isCallableSymbol, isTypeSymbol } from '../domain/scip-symbol.js';
import type { UseForm } from '../storage/occurrence-blobs.js';
import { withoutLiterals } from './declaration-extent.js';
import type { SourceRange } from './document-layout.js';

interface Syntax {
  /** Text over several lines, which may show code without being any. */
  blocks?: RegExp;
  /** Starts a statement that names other modules. */
  imports?: RegExp;
  /** The statement goes on until a semicolon, and not only until its brackets are closed. */
  semicolon?: true;
  /** `list.map { … }` calls. */
  blockCalls?: true;
  /** `list.clear` calls without brackets, so that every use of something callable counts. */
  bareCalls?: true;
}

const JVM: Syntax = { imports: /^\s*import\s/ };
const KOTLIN: Syntax = { ...JVM, blockCalls: true };
const PYTHON: Syntax = { imports: /^\s*(?:import|from)\s/, blocks: /("""|''')[\s\S]*?\1/g };
const C: Syntax = { imports: /^\s*#\s*include\b/ };
const DOTNET: Syntax = { imports: /^\s*(?:global\s+)?(?:using|Imports)\s+[\w.=\s]+;?\s*$/ };
const CLOJURE: Syntax = { imports: /^\s*\((?:ns|require|import|use)\b/ };
const SYNTAX: Readonly<Record<string, Syntax>> = {
  py: PYTHON,
  pyi: PYTHON,
  rs: { imports: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:use|extern\s+crate)\s/, semicolon: true },
  go: { imports: /^import\b/ },
  java: JVM,
  kt: KOTLIN,
  kts: KOTLIN,
  scala: { ...JVM, bareCalls: true },
  rb: { imports: /^\s*(?:require|require_relative|load|autoload)\b/, bareCalls: true },
  c: C,
  h: C,
  cc: C,
  cpp: C,
  cxx: C,
  hpp: C,
  hh: C,
  hxx: C,
  cs: DOTNET,
  vb: { ...DOTNET, bareCalls: true },
  // Inside a class, `use` mixes a trait in.
  php: { imports: /^use\s/, semicolon: true },
  dart: { imports: /^\s*(?:import|export|part)\s/, semicolon: true },
  clj: CLOJURE,
  cljs: CLOJURE,
  cljc: CLOJURE,
};

/** Lines of the statements that name other modules. */
export function importLines(path: string, lines: readonly string[]): ReadonlySet<number> {
  const { imports, semicolon, blocks } = syntaxOf(path);
  const found = new Set<number>();
  if (!imports) return found;
  if (blocks) lines = blanked(lines.join('\n'), blocks).split('\n');
  for (let at = 0; at < lines.length; at++) {
    if (!imports.test(lines[at]!)) continue;
    for (let depth = 0; at < lines.length; at++) {
      found.add(at);
      const code = withoutLiterals(lines[at]!);
      for (const character of code)
        if ('([{'.includes(character)) depth++;
        else if (')]}'.includes(character)) depth--;
      if (depth <= 0 && !code.endsWith('\\') && (!semicolon || code.includes(';'))) break;
    }
  }
  return found;
}

/**
 * How another language uses a name, which its indexer does not say. A call is
 * told from any other use by the bracket behind it.
 */
export function useForms(path: string, lines: readonly string[]): (symbol: string, range: SourceRange) => UseForm {
  const syntax = syntaxOf(path);
  const { bareCalls, blockCalls } = syntax;
  const imports = importLines(path, lines);
  return (symbol, [startLine, startCharacter, endLine, endCharacter]) => {
    if (imports.has(startLine)) return 'import';
    const callable = isCallableSymbol(symbol) || symbol.endsWith('!');
    if (!callable && !isTypeSymbol(symbol)) return 'reference';
    if (callable && bareCalls) return 'call';
    const rest = lines[endLine]?.slice(endCharacter) ?? '';
    const isCalled =
      syntax === CLOJURE
        ? /\(\s*$/.test(lines[startLine]?.slice(0, startCharacter) ?? '')
        : opensCall(rest) || (blockCalls && /^\s*\{/.test(rest));
    if (!isCalled) return 'reference';
    return callable ? 'call' : 'construct';
  };
}

const blanked = (text: string, parts: RegExp): string => text.replace(parts, (part) => part.replace(/[^\n]/g, ' '));

const syntaxOf = (path: string): Syntax => SYNTAX[extensionOf(path)] ?? {};

/** `(…)`, `<T>(…)`, `::<T>(…)`, `[T](…)` and the `!` of a Rust macro. */
function opensCall(rest: string): boolean {
  if (/^!\s*[([{]/.test(rest)) return true;
  const generic = /^\s*(?:::)?\s*([<[])/.exec(rest);
  if (!generic) return /^\s*\(/.test(rest);
  const [open, close] = generic[1] === '<' ? '<>' : '[]';
  let depth = 0;
  for (let at = generic[0].length - 1; at < rest.length; at++) {
    if (rest[at] === open) depth++;
    else if (rest[at] === close && --depth === 0) return /^\s*\(/.test(rest.slice(at + 1));
  }
  return false;
}
