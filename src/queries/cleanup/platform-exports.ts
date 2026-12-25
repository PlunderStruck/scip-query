/** What stands in for a declaration on another platform. An import resolves to one of them, and needs them all. */
import { getSourceLines } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import type { FileImport } from '../../storage/file-imports.js';
import { fileOccurrences } from '../../storage/scip-occurrences.js';
import type { FileGraph } from './file-graph.js';

/** The class in `Button#render().` with what follows it. */
const MEMBER = /^([^#]+#)(.+)$/;

export class PlatformExports {
  constructor(
    private readonly db: ScipDatabase,
    private readonly graph: FileGraph,
    private readonly imports: readonly FileImport[],
    /** The symbol of each file, which starts those of all it declares. */
    private readonly fileSymbols: ReadonlyMap<string, string>,
  ) {}

  /** What variants of a file export by the name that the file exports a symbol by. */
  twinsOf(file: string, symbol: string): readonly string[] {
    const home = this.fileSymbols.get(file)!;
    const [, owner, member] = MEMBER.exec(symbol.slice(home.length)) ?? [];
    if (owner === undefined) return this.#twins.get(symbol) ?? [];
    return (this.#twins.get(home + owner) ?? []).map((one) => one + member);
  }

  /** `native/Button` and `web/Button`, when `index.native.ts` exports the one and `index.web.ts` the other. */
  get #twins(): ReadonlyMap<string, readonly string[]> {
    if (this.#twinsOnce) return this.#twinsOnce;
    const twins = new Map<string, string[]>();
    for (const file of this.fileSymbols.keys()) {
      const others = this.graph.variantsOf(file).map((other) => this.#exportsOf(other));
      if (others.length === 0) continue;
      for (const [name, symbol] of this.#exportsOf(file)) {
        const same = others.flatMap((exported) => exported.get(name) ?? []).filter((other) => other !== symbol);
        twins.set(symbol, [...(twins.get(symbol) ?? []), ...same]);
      }
    }
    return (this.#twinsOnce = twins);
  }
  #twinsOnce?: ReadonlyMap<string, readonly string[]>;

  /** The symbols a file exports by their names there, its own and those of other files. */
  #exportsOf(file: string, seen: ReadonlySet<string> = new Set()): ReadonlyMap<string, string> {
    if (seen.has(file)) return new Map();
    const lines = getSourceLines(this.db, file);
    const passed = (fileOccurrences(this.db, file) ?? []).flatMap(({ form, symbol, startLine, startChar, endChar }) => {
      // In `one as other` both names stand for the same.
      return form === 'export' ? [[(lines[startLine] ?? '').slice(startChar, endChar), symbol] as const] : [];
    });
    const whole = this.imports.filter((one) => one.file === file && one.form === 'reexport-all' && one.target !== null);
    return new Map([
      ...whole.flatMap(({ target }) => [...this.#exportsOf(target!, new Set([...seen, file]))]),
      ...this.#declaredIn(file),
      ...passed,
    ]);
  }

  #declaredIn(file: string): Array<readonly [string, string]> {
    const home = this.fileSymbols.get(file);
    if (home === undefined) return [];
    return this.db
      .all<{ symbol: string; name: string; exported: number }>(
        `SELECT g.symbol, g.display_name AS name, r.exported FROM defn_enclosing_ranges r
           JOIN documents d ON d.id = r.document_id JOIN global_symbols g ON g.id = r.symbol_id
          WHERE d.relative_path = ? AND r.exported > 0`,
        file,
      )
      .filter(({ symbol }) => !MEMBER.test(symbol.slice(home.length)))
      .map(({ symbol, name, exported }) => [exported === 2 ? 'default' : name, symbol]);
  }
}
