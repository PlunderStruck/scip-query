/** Counts how many files each of many files leads to. */
export class Reaching {
  readonly #numbers = new Map<string, number>();
  readonly #targets: Int32Array[] = [];
  /** For each file, the last search that came by. */
  readonly #seen: Int32Array;
  #searches = 0;

  constructor(graph: ReadonlyMap<string, ReadonlySet<string>>) {
    const numberOf = (file: string): number => {
      const known = this.#numbers.get(file);
      if (known !== undefined) return known;
      this.#numbers.set(file, this.#numbers.size);
      return this.#numbers.size - 1;
    };
    for (const [file, targets] of graph) this.#targets[numberOf(file)] = Int32Array.from(targets, numberOf);
    this.#seen = new Int32Array(this.#numbers.size);
  }

  from(file: string): number {
    const start = this.#numbers.get(file);
    if (start === undefined) return 0;
    const search = ++this.#searches;
    this.#seen[start] = search;
    const found = [start];
    for (let at = 0; at < found.length; at++)
      for (const target of this.#targets[found[at]!] ?? []) {
        if (this.#seen[target] === search) continue;
        this.#seen[target] = search;
        found.push(target);
      }
    return found.length - 1;
  }
}
