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
  /** Files by their path without its ending, which `index.js` and `index.mjs` share. */
  readonly #files = new Map<string, string[]>();
  /** The same paths by their last part. */
  readonly #stems = new Map<string, string[]>();

  constructor(files: readonly string[]) {
    for (const file of files) {
      const stem = file.replace(ENDING, '');
      const twins = this.#files.get(stem);
      if (twins) {
        twins.push(file);
        continue;
      }
      this.#files.set(stem, [file]);
      const name = stem.slice(stem.lastIndexOf('/') + 1);
      const known = this.#stems.get(name);
      if (known) known.push(stem);
      else this.#stems.set(name, [stem]);
    }
  }

  /** What a relative path leads to, with or without its ending. */
  at(path: string, folder: string): string[] {
    const stem = join(folder, path);
    if (stem === null) return [];
    const twins = this.#files.get(stem.replace(ENDING, ''));
    const kind = moduleKind(stem);
    if (kind !== undefined && twins) return twins.filter((file) => moduleKind(file) === kind);
    return twins ?? this.#files.get(stem) ?? this.#files.get(stem ? `${stem}/index` : 'index') ?? [];
  }

  /** The file an import in a component leads to. */
  imported(specifier: string, folder: string): string[] {
    if (specifier.startsWith('.')) return this.at(specifier, folder);
    for (const [alias, places] of ALIASES)
      if (alias.test(specifier))
        for (const place of places) {
          const found = this.fromAbove(specifier.replace(alias, place), folder);
          if (found.length > 0) return found;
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
      if (found.length > 0) return found;
      const ending = `/${rest.replace(ENDING, '')}`;
      const same = alike.filter((stem) => stem.endsWith(ending)).map((stem) => this.#files.get(stem)!);
      // A bare name such as `index.js` says too little when many files have it.
      if (bare) return same.length === 1 ? same[0]! : [];
      if (same.length > 0) return same.flat();
      rest = rest.slice(rest.indexOf('/') + 1);
      if (!rest.includes('/')) return [];
    }
  }

  /**
   * The files a target in package.json publishes, whose path may be that of the compiled file and may hold a `*`.
   * A target like `./*` opens the whole package, which is no more than what npm ships of it.
   */
  published(target: string, folder: string, shipped?: readonly string[]): string[] {
    const path = target.replace(/^\.\//, '');
    const prefix = folder && `${folder}/`;
    if (path.includes('*')) return this.#matching(path, prefix, path.startsWith('*') ? within(shipped) : () => true);
    for (const variant of [path, ...sourcesOf(path)]) {
      const found = this.at(variant, folder);
      if (found.length > 0) return found;
    }
    // A bundler may name its output after a file deeper in the source.
    const name = path.slice(path.lastIndexOf('/') + 1).replace(ENDING, '');
    const alike = (this.#stems.get(name) ?? []).filter((stem) => stem.startsWith(`${prefix}src/`));
    return OUTPUT.test(path) && alike.length === 1 ? this.#files.get(alike[0]!)! : [];
  }

  /** Files of a package that a path with a `*` fits, which stands for one character or more. */
  #matching(path: string, prefix: string, isOpen: (file: string) => boolean): string[] {
    const end = path.slice(path.indexOf('*') + 1);
    const ending = end.replace(ENDING, '');
    if (/\.[^./]+$/.test(ending)) return [];
    const find = (start: string, isRight: (file: string) => boolean): string[] =>
      [...this.#files].flatMap(([stem, files]) =>
        stem.startsWith(prefix + start) && stem.slice(prefix.length + start.length + 1).endsWith(ending)
          ? files.filter((file) => isOpen(file.slice(prefix.length)) && isRight(file))
          : [],
      );
    const startOf = (variant: string): string => variant.slice(0, variant.indexOf('*'));
    const exact = find(startOf(path), (file) => end === ending || moduleKind(file) === moduleKind(end));
    if (exact.length > 0) return exact;
    const sources = sourcesOf(path).map(startOf).filter(Boolean);
    return sources.map((start) => find(start, () => true)).find((found) => found.length > 0) ?? [];
  }

  #compiledFrom(path: string, folder: string): string[] {
    for (const place of [path, ...sourcesOf(path)]) {
      const found = this.fromAbove(place, folder);
      if (found.length > 0) return found;
    }
    return [];
  }

  /** What a path leads to, seen from the folder and from each folder above it, nearest first. */
  fromAbove(path: string, folder: string): string[] {
    for (let at = folder; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
      const found = this.at(path, at);
      if (found.length > 0 || at === '') return found;
    }
  }
}

/** Where the source of a compiled file may be. A bundler makes `.mjs` and `.cjs` from the same one. */
function sourcesOf(path: string): string[] {
  if (!OUTPUT.test(path)) return [];
  const name = path.replace(ENDING, '');
  // `build/esm/index` is as good as `build/index`.
  const inner = [name.replace(OUTPUT, '')];
  while (OUTPUT.test(inner.at(-1)!)) inner.push(inner.at(-1)!.replace(OUTPUT, ''));
  return ['src/', 'lib/', ''].flatMap((folder) => inner.map((rest) => folder + rest));
}

/** `m` for `.mjs` and what compiles to it, `c` for `.cjs`, else nothing. */
const moduleKind = (path: string): string | undefined => /\.([cm]?)[jt]sx?$/.exec(path)?.[1];

/** Whether npm puts a file of the package into it. Without a list, it takes them all. */
export function within(shipped: readonly string[] | undefined): (file: string) => boolean {
  if (!shipped) return () => true;
  const places = shipped.map((place) => place.replace(/^(?:\.?\/)+/, '').replace(/[/*]+$/, ''));
  return (file) => places.some((place) => place === '' || file === place || file.startsWith(`${place}/`));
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
