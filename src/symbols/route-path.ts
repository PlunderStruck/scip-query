/** Paths of requests and of routes, part by part. */

/** The parts of a path in small letters. */
export const partsOfPath = (path: string): string[] =>
  path
    .replace(/^\w+:\/\/[^/]*/, '')
    .toLowerCase()
    .split('/')
    .filter(Boolean);

/** What can be anything in a part: `:id`, `{id}`, `[id]`, `$id`, `*` and the `${name}` in `${name}.svg`. */
const OPEN = /\$?\{[^}]*\}?|\[+[^\]]*\]*|^[:$][\w$]*(?:\([^)]*\))?[?*+]?|\*+/g;
export const isOpen = (part: string): boolean => part.replace(OPEN, '') === '';
/** Whether nothing in a part is open. */
export const isPlain = (part: string): boolean => part !== '' && part.replace(OPEN, '') === part;
/** Whether a part says something itself. The parts of `/:path{/:more}` do not. */
export const isNamed = (part: string): boolean => /\w/.test(part.replace(OPEN, ''));

/** What code puts into a path that it asks for, with the words of its name. */
export const isPutIn = (asked: string): boolean => /^\{[^}]*\}$/.test(asked);

/** Whether a part of a route is one of a path. `${Paths.eventTypes}` may well be `event-types`. */
export function fits(part: string, asked: string): boolean {
  if (part === asked) return true;
  if (isPutIn(asked)) return isOpen(part) || names(wordsOf(asked), part);
  const [first, ...others] = part.split(OPEN);
  const last = others.pop();
  if (last === undefined || !asked.startsWith(first!)) return false;
  let from = first!.length;
  for (const fixed of others) {
    const at = asked.indexOf(fixed, from);
    if (at === -1) return false;
    from = at + fixed.length;
  }
  return asked.slice(from).endsWith(last);
}

/** The words of a text in small letters, without the `s` of many. */
export function wordsOf(text: string): readonly string[] {
  let words = WORDS.get(text);
  if (!words) {
    words = text
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map((word) => word.replace(/(?<=\w{2})s$/, ''));
    if (WORDS.size === MANY_TEXTS) WORDS.clear();
    WORDS.set(text, words);
  }
  return words;
}
/** The same few parts of paths are taken apart over and over. */
const WORDS = new Map<string, readonly string[]>();
const MANY_TEXTS = 20_000;

/** Whether some words have all of a part of a path, be there one of it or many. */
export function names(words: readonly string[], part: string): boolean {
  const own = wordsOf(part);
  return own.length > 0 && own.every((word) => words.includes(word));
}

/** `[...path]` takes all that follows, and `[[...path]]` also nothing. */
const REST = /^\[\[?\.\.\..*\]$/;
export const isRest = (part: string): boolean => REST.test(part);

/** Routes whose whole paths are known, by their parts. */
export class RouteTree<T> {
  readonly #fixed = new Map<string, RouteTree<T>>();
  readonly #open = new Map<string, RouteTree<T>>();
  readonly #here: T[] = [];
  readonly #rest: T[] = [];

  add([part, ...others]: readonly string[], route: T): void {
    if (part === undefined) this.#here.push(route);
    else if (isRest(part)) {
      this.#rest.push(route);
      if (part.startsWith('[[')) this.#here.push(route);
    } else {
      const known = isPlain(part) ? this.#fixed : this.#open;
      const next = known.get(part) ?? new RouteTree<T>();
      known.set(part, next);
      next.add(others, route);
    }
  }

  /** What answers a path. A part that a route names goes before one that can be anything, as in all frameworks. */
  find([part, ...others]: readonly string[]): readonly T[] {
    if (part === undefined) return this.#here;
    const named = this.#fixed.get(part)?.find(others) ?? [];
    if (named.length > 0) return named;
    const open = this.#findOpen(part, others);
    if (open.length > 0) return open;
    const some = isPutIn(part) ? this.#findSome(part, others) : [];
    return some.length > 0 ? some : this.#rest;
  }

  #findOpen(part: string, others: readonly string[]): readonly T[] {
    for (const [open, next] of this.#open) {
      const found = fits(open, part) ? next.find(others) : [];
      if (found.length > 0) return found;
    }
    return [];
  }

  /** What nobody knows may be any of a few ends, as in `/members/7/${action}`, unless its name says which. */
  #findSome(part: string, others: readonly string[]): readonly T[] {
    const all = [...this.#fixed];
    const meant = all.filter(([name]) => fits(name, part));
    const some = meant.length > 0 || others.length > 0 ? meant : all;
    return some.flatMap(([, next]) => next.find(others));
  }
}
