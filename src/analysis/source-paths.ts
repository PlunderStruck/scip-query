/** Finds the TypeScript or JavaScript file that a path in some other file stands for. */
const ENDING = /(?:\.d)?\.[cm]?[jt]sx?$/;
/** Folders that compiled files go to, in place of `src` or of nothing. */
const OUTPUT = /^(?:dist|build|out|lib|output|esm|cjs|umd)\//;
/** What `@/x`, `~/x`, `$lib/x` and the like usually stand for, from the folder of the package. */
const ALIASES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^(?:@|~|~~|#)\/|^#/, ['src/', 'app/', '']],
  [/^\$lib(?:\/|$)/, ['src/lib/']],
  [/^\$(?:src|components?)\//, ['src/', 'src/components/']],
];

export class SourcePaths {
  /** Files by their path without its ending. */
  readonly #files = new Map<string, string>();
  /** The same paths by their last part. */
  readonly #stems = new Map<string, string[]>();

  constructor(files: readonly string[]) {
    for (const file of files) {
      const stem = file.replace(ENDING, '');
      this.#files.set(stem, file);
      const name = stem.slice(stem.lastIndexOf('/') + 1);
      const known = this.#stems.get(name);
      if (known) known.push(stem);
      else this.#stems.set(name, [stem]);
    }
  }

  /** The file a relative path leads to, with or without its ending. */
  at(path: string, folder: string): string[] {
    const stem = join(folder, path);
    if (stem === null) return [];
    const file =
      this.#files.get(stem.replace(ENDING, '')) ??
      this.#files.get(stem) ??
      this.#files.get(stem ? `${stem}/index` : 'index');
    return file === undefined ? [] : [file];
  }

  /** The file an import in a component leads to. */
  imported(specifier: string, folder: string): string[] {
    if (specifier.startsWith('.')) return this.at(specifier, folder);
    for (const [alias, places] of ALIASES)
      if (alias.test(specifier))
        for (const place of places) {
          const found = this.#fromAbove(specifier.replace(alias, place), folder);
          if (found) return [found];
        }
    return [];
  }

  /** Files that text naming a path with its ending may mean: from the nearest folder where it leads somewhere, else any that end in it. */
  named(text: string, folder: string): string[] {
    if (text.startsWith('//') || text.includes('node_modules')) return [];
    const direct = /^\.{1,2}\//.test(text) ? this.at(text, folder) : [];
    if (direct.length > 0) return direct;
    let rest = text.replace(/^(?:\.{0,2}\/)+/, '');
    const bare = !rest.includes('/');
    const alike = this.#stems.get(rest.slice(rest.lastIndexOf('/') + 1).replace(ENDING, '')) ?? [];
    for (;;) {
      const found = this.#compiledFrom(rest, folder);
      if (found) return [found];
      const ending = `/${rest.replace(ENDING, '')}`;
      const same = alike.filter((stem) => stem.endsWith(ending)).map((stem) => this.#files.get(stem)!);
      // A bare name such as `index.js` says too little when many files have it.
      if (bare) return same.length === 1 ? same : [];
      if (same.length > 0) return same;
      rest = rest.slice(rest.indexOf('/') + 1);
      if (!rest.includes('/')) return [];
    }
  }

  /** The files a target in package.json publishes, whose path may be that of the compiled file and may hold a `*`. */
  published(target: string, folder: string): string[] {
    const path = target.replace(/^\.\//, '');
    const variants = OUTPUT.test(path) ? [path, path.replace(OUTPUT, 'src/'), path.replace(OUTPUT, '')] : [path];
    const prefix = folder && `${folder}/`;
    if (path.includes('*')) {
      const starts = variants.map((variant) => prefix + variant.slice(0, variant.indexOf('*')));
      return [...this.#files]
        .filter(([stem]) => starts.some((start) => start !== '' && stem.startsWith(start)))
        .map(([, file]) => file);
    }
    for (const variant of variants) {
      const found = this.at(variant, folder);
      if (found.length > 0) return found;
    }
    // A bundler may name its output after a file deeper in the source.
    const name = path.slice(path.lastIndexOf('/') + 1).replace(ENDING, '');
    const alike = (this.#stems.get(name) ?? []).filter((stem) => stem.startsWith(`${prefix}src/`));
    return OUTPUT.test(path) && alike.length === 1 ? [this.#files.get(alike[0]!)!] : [];
  }

  #compiledFrom(path: string, folder: string): string | undefined {
    const found = this.#fromAbove(path, folder);
    if (found || !OUTPUT.test(path)) return found;
    return this.#fromAbove(path.replace(OUTPUT, 'src/'), folder) ?? this.#fromAbove(path.replace(OUTPUT, ''), folder);
  }

  /** The path seen from the folder and from each folder above it, nearest first. */
  #fromAbove(path: string, folder: string): string | undefined {
    for (let at = folder; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
      const [found] = this.at(path, at);
      if (found || at === '') return found;
    }
  }
}

/** `path` from `folder`, or null when it leaves the project. */
function join(folder: string, path: string): string | null {
  const parts = folder === '' ? [] : folder.split('/');
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.join('/');
}
