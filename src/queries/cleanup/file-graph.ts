/** Which files lead to which others: over imports, over paths in strings, and to variants for other platforms. */
import { reach } from '../../domain/reach.js';
import type { FileImport } from '../../storage/file-imports.js';

const CODE_FILE = /\.[cm]?[jt]sx?$/;
const PLATFORM = /\.(?:web|native|ios|android|macos|windows|electron|browser|node|server|client)(?=\.[cm]?[jt]sx?$)/;

export class FileGraph {
  readonly #targets = new Map<string, string[]>();
  readonly #importers = new Map<string, Set<string>>();
  readonly #variants = new Map<string, readonly string[]>();

  constructor(
    files: readonly string[],
    imports: readonly FileImport[],
    named: ReadonlyArray<{ from: string; to: string }>,
  ) {
    for (const { file, target } of imports) if (target !== null && file !== target) this.addUse(file, target);
    for (const { from, to } of named) this.#lead(from, to);
    for (const family of platformFamilies(files))
      for (const member of family) {
        const others = family.filter((other) => other !== member);
        for (const other of others) this.#lead(member, other);
        this.#variants.set(member, others);
      }
  }

  /** The first needs something of the second. */
  addUse(file: string, target: string): void {
    this.#lead(file, target);
    const importers = this.#importers.get(target);
    if (importers) importers.add(file);
    else this.#importers.set(target, new Set([file]));
  }

  importersOf(file: string): string[] {
    return [...(this.#importers.get(file) ?? [])].sort();
  }

  /** Files that stand in for this one on another platform. An import resolves to one of them. */
  variantsOf(file: string): readonly string[] {
    return this.#variants.get(file) ?? [];
  }

  reach(from: Iterable<string>): Set<string> {
    return reach(this.#targets, from);
  }

  #lead(from: string, to: string): void {
    const targets = this.#targets.get(from);
    if (targets) targets.push(to);
    else this.#targets.set(from, [to]);
  }
}

/** Variants of one module for several platforms, of which an import names one or none. */
function platformFamilies(files: readonly string[]): string[][] {
  const families = new Map<string, string[]>();
  const variants = files.filter((file) => PLATFORM.test(file));
  if (variants.length === 0) return [];
  const known = new Set(files);
  for (const file of variants) {
    const base = file.replace(PLATFORM, '').replace(CODE_FILE, '');
    const family =
      families.get(base) ??
      ['.ts', '.tsx', '.js', '.jsx', '.d.ts'].map((ending) => base + ending).filter((name) => known.has(name));
    families.set(base, [...family, file]);
  }
  return [...families.values()].filter((family) => family.length > 1);
}
