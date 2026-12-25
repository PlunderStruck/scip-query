/** Finds what answers a request such as `POST https://pay.dev/api/members/7` by the texts that the ways there are declared with. */
import { groupBy } from '../domain/group-by.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbValue } from '../storage/per-db-cache.js';
import { holds } from './places.js';
import { isTest, METHODS, methodOf, parseText, readCalls, type TextCall, thoseMeant } from './text-lookup.js';

interface Route {
  call: TextCall;
  /** Below `@Controller('members')`, the path of `@Get(':id')` begins with `members`. */
  parts: string[];
  /** Where its beginning may show when no text has it, as in `src/members/routes.ts`. */
  place: string;
}

interface Likeness {
  /** All of its parts are how the wanted ones end. */
  isEnd: boolean;
  /** How many parts are the same in a row. */
  same: number;
  /** How many of the parts before those its place names, without such as `api` and `v1`. */
  near: number;
  /** Whether its place has a word like those, too. */
  isWithin: boolean;
  /** It answers one kind of request, unlike a whole class or router. */
  isOne: boolean;
  /** How many parts are left over. */
  other: number;
}

/** Calls that a path ends in, as `/api/members/7` does in `/members/:id`: those of a kind that say the most of it. */
export function callsAtEnd<T>(db: ScipDatabase, text: string, ofKind: (call: TextCall) => T | null): T[] {
  let first: Likeness | null = null;
  const found: T[] = [];
  for (const { call, ...like } of routesLike(db, text)) {
    if (!like.isEnd || (first && !isAsGood(like, first))) break;
    const one = ofKind(call);
    if (one === null) continue;
    first = like;
    found.push(one);
  }
  return found;
}

const isAsGood = (one: Likeness, other: Likeness): boolean =>
  one.same === other.same && one.near === other.near && one.isOne === other.isOne;

/** Calls whose texts have the most parts in common with a text, from its end or its beginning. */
export const callsWithTextLike = (db: ScipDatabase, text: string, limit: number): TextCall[] =>
  routesLike(db, text)
    .slice(0, limit)
    .map(({ call }) => call);

function routesLike(db: ScipDatabase, text: string): (Likeness & { call: TextCall })[] {
  const { key, method } = parseText(text);
  const wanted = partsOf(key.replace(/[?#].*$/s, ''));
  if (wanted.length === 0) return [];
  const like = routesOf(db)
    .map((route) => ({ call: route.call, isOne: methodOf(route.call) !== undefined, ...likeness(wanted, route) }))
    // `cache.set('${kind}/${id}', …)` could be anything.
    .filter(({ isEnd, same, near, isOne }) => (isEnd ? same > 0 || (isOne && near > 0) : same * 2 >= wanted.length))
    .sort(
      (left, right) =>
        Number(right.isEnd) - Number(left.isEnd) ||
        right.same - left.same ||
        right.near - left.near ||
        Number(right.isOne) - Number(left.isOne) ||
        Number(right.isWithin) - Number(left.isWithin) ||
        left.other - right.other,
    );
  const best = like.filter(({ isEnd }) => isEnd === like[0]!.isEnd);
  const meant = new Set(
    thoseMeant(
      best.map(({ call }) => call),
      { name: '', method },
    ),
  );
  return meant.size > 0 ? best.filter(({ call }) => meant.has(call)) : best;
}

/** What hands something on under a path or with a call such as `router.post`, and the methods below decorators such as `@Get()`. */
const routesOf = (db: ScipDatabase): readonly Route[] => ROUTES.get(db, () => readRoutes(db));
const ROUTES = createPerDbValue<readonly Route[]>();

function readRoutes(db: ScipDatabase): Route[] {
  const isRequest = METHODS.map((method) => `k.name LIKE '%.${method}'`).join(' OR ');
  const rows = readCalls(db, `(k.key LIKE '%/%' OR k.name LIKE '@%' OR ${isRequest}) ORDER BY k.id`);
  const tests = new Set([...new Set(rows.map(({ file }) => file))].filter(isTest));
  const calls = rows.filter(({ file }) => !tests.has(file));
  const decorators = groupBy(
    calls.filter(({ name, key }) => name.startsWith('@') && key !== ''),
    ({ documentId }) => documentId,
  );
  return calls.flatMap((call) => {
    if (methodOf(call) === undefined || !call.name.startsWith('@'))
      return call.key.includes('/') || isRouted(call) ? [{ call, parts: partsOf(call.key), place: call.file }] : [];
    const above = (decorators.get(call.documentId) ?? []).filter((one) => isAround(one, call));
    // Those of a class stand in the order in which they are written, and the one with the path is mostly the last.
    const prefix = above.find(({ name }) => ROUTER.test(name)) ?? above.at(-1);
    return [
      {
        call,
        parts: [...partsOf(prefix?.key ?? '', true), ...partsOf(call.key)],
        place: `${call.file} ${prefix?.key ?? ''}`,
      },
    ];
  });
}

/** `router.post('members.list', …)` answers requests, and `cache.get('list', …)` does not. */
const ROUTED = /(?:router|routes?|app|server)\.\w+$/i;
export const isRouted = ({ name }: TextCall): boolean => ROUTED.test(name);

/** `@Controller`, `@RestController`, `@Route` and `@Path`. */
const ROUTER = /controller|route|path/i;

const isAround = (outer: TextCall, { startLine: line, startChar: character }: TextCall): boolean =>
  (outer.startLine !== line || outer.startChar !== character) && holds(outer, { line, character });

/** A constant such as `Path.Members`, whose text is elsewhere. */
const UNKNOWN = '::';
const isUnknown = (part: string | undefined): boolean => part === undefined || part === UNKNOWN;

/** The parts of a path in small letters. */
function partsOf(key: string, isPrefix = false): string[] {
  if (isPrefix && /^[A-Z][\w$]*\.[\w$.]+$/.test(key)) return [UNKNOWN];
  return key
    .replace(/^\w+:\/\/[^/]*/, '')
    .toLowerCase()
    .split('/')
    .filter(Boolean);
}

/** What can be anything in a part: `:id`, `{id}`, `[id]`, `$id`, `*` and the `${name}` in `${name}.svg`. */
const OPEN = /\$?\{[^}]*\}?|\[[^\]]*\]?|^[:$][\w$]*(?:\([^)]*\))?[?*+]?|\*+/g;
const isOpen = (part: string): boolean => part.replace(OPEN, '') === '';

/** Whether a part of a route is one of a path. */
function fits(part: string, asked: string | undefined): boolean {
  if (asked === undefined || part === asked) return asked !== undefined;
  if (part === UNKNOWN) return isWord(asked);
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

function likeness(wanted: readonly string[], { parts, place }: Route): Omit<Likeness, 'isOne'> {
  const [end, start] = [inCommon(wanted.toReversed(), parts.toReversed()), inCommon(wanted, parts)];
  const best = start.same > end.same ? start : end;
  const isEnd = end.length === parts.length;
  const other = wanted.length + parts.length - 2 * best.length;
  if (!isEnd) return { isEnd, same: best.same, near: 0, isWithin: false, other };
  const words = new Set(wordsOf(place));
  const all = wanted.filter((_, at) => isUnknown(parts.at(at - wanted.length)));
  const before = all.filter((part) => !COMMON.test(part));
  const unnamed = before.toReversed().findIndex((part) => !names(words, part));
  const isWithin = all.some((part) => COMMON.test(part) && names(words, part));
  return { isEnd, same: end.same, near: unnamed === -1 ? before.length : unnamed, isWithin, other };
}

/** What the paths of a whole server begin with, which says little about one of them. */
const COMMON = /^(?:api|rest|v\d+)$/;

/** Whether a part says what it is, unlike `7` and `:id`. */
const isWord = (part: string): boolean => /^[a-z]/.test(part);

/** Whether some words have all of a part of a path, be there one of it or many. */
const names = (words: ReadonlySet<string>, part: string): boolean => wordsOf(part).every((word) => words.has(word));

const wordsOf = (text: string): string[] =>
  text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map(singular);

const singular = (word: string): string => word.replace(/(?<=\w{2})s$/, '');

function inCommon(wanted: readonly string[], parts: readonly string[]): { same: number; length: number } {
  const until = parts.findIndex((part, at) => !fits(part, wanted[at]));
  const common = until === -1 ? parts : parts.slice(0, until);
  return { same: common.filter((part) => part !== UNKNOWN && !isOpen(part)).length, length: common.length };
}
