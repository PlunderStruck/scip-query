/** Finds what answers a request such as `POST https://pay.dev/api/members/7` by the texts that the ways there are declared with. */
import { groupBy } from '../domain/group-by.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbValue } from '../storage/per-db-cache.js';
import { holds, PAGE } from './places.js';
import { fits, isNamed, isOpen, isPlain, isPutIn, names, partsOfPath, wordsOf } from './route-path.js';
import {
  isSameCall,
  isTest,
  METHODS,
  methodOf,
  parseText,
  readCalls,
  type TextCall,
  thoseMeant,
} from './text-lookup.js';

interface Route {
  call: TextCall;
  /** Below `@Controller('members')`, the path of `@Get(':id')` begins with `members`. */
  parts: string[];
  /** Where its beginning may show when no text has it, as in `src/members/routes.ts`. */
  place: string;
  /** Nothing but such as `/api/v1` can stand before its parts, for those of its class are known. */
  isWhole?: boolean;
}

interface Likeness {
  /** All of its parts are how the wanted ones end. */
  isEnd: boolean;
  /** How many parts are the same in a row. */
  same: number;
  /** How many of those say something, unlike `api` and `v1`. */
  said: number;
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

/**
 * Calls that answer a path as a whole: what stands before their own text is what the path of a server begins with, or shows in
 * the place where they are.
 */
export function callsAnswering(
  db: ScipDatabase,
  path: string,
  method: string | undefined,
  isWanted: (call: TextCall) => boolean,
): TextCall[] {
  const wanted = partsOfPath(path);
  const near = routesNear(db, wanted);
  const found = near.flatMap((route) => {
    // A client is told once that all of its paths begin with `/v1`.
    const parts = COMMON.test(wanted[0]!) ? route.parts : route.parts.slice(commonIn(route.parts));
    const { isEnd, same, said, near: named } = likeness(wanted, { ...route, parts });
    const before = wanted.slice(0, Math.max(0, wanted.length - parts.length));
    const others = before.filter((part) => !COMMON.test(part)).length;
    const isMeant = others === (route.isWhole ? 0 : named);
    const isWhole = isEnd && isMeant && same + (methodOf(route.call) ? named : 0) > 0;
    return isWhole && isWanted(route.call) ? [{ call: route.call, says: said * 10_000 + same * 100 + named }] : [];
  });
  const meant = thoseMeant(
    found.map(({ call }) => call),
    { name: '', method },
  );
  const best = found.filter(({ call }) => meant.includes(call));
  const most = Math.max(...best.map(({ says }) => says));
  return best.filter(({ says }) => says === most).map(({ call }) => call);
}
/** How many of the parts that a path begins with say nothing about it. */
const commonIn = (parts: readonly string[]): number => {
  const first = parts.findIndex((part) => !COMMON.test(part));
  return first === -1 ? parts.length : first;
};

/** Unlike `cache.set('${kind}/${id}', …)`, and unlike `translate('Pull from {0}/{1}', name)`. */
const saysSomething = ({ call, parts }: Route): boolean =>
  methodOf(call) !== undefined || (parts.some(isNamed) && !/\s(?![^{}]*\})/.test(call.key));

/** Routes by the last part that they name, and by how far that is from their end. */
interface NamedRoutes {
  /** For each distance, those that name a part there, and the names by their first words. */
  byDistance: readonly {
    readonly byName: ReadonlyMap<string, readonly Route[]>;
    readonly byWord: ReadonlyMap<string, readonly string[]>;
  }[];
  /** Those that name nothing which says much. */
  others: readonly Route[];
}

/** The routes whose last named part a path has in the same place. */
function routesNear(db: ScipDatabase, wanted: readonly string[]): Route[] {
  const { byDistance, others } = NAMED.get(db, () => namedRoutes(routesOf(db).filter(saysSomething)));
  const near = byDistance.flatMap(({ byName, byWord }, distance) => {
    const part = wanted.at(-1 - distance);
    if (part === undefined) return [];
    if (!isPutIn(part)) return byName.get(part) ?? [];
    const some = [...new Set(wordsOf(part))].flatMap((word) => byWord.get(word) ?? []);
    return some.flatMap((name) => (fits(name, part) ? byName.get(name)! : []));
  });
  return [...near, ...others];
}
const NAMED = createPerDbValue<NamedRoutes>();

function namedRoutes(routes: readonly Route[]): NamedRoutes {
  const byDistance: Map<string, Route[]>[] = [];
  const others: Route[] = [];
  for (const route of routes) {
    const distance = route.parts.toReversed().findIndex((part) => isPlain(part) && part !== UNKNOWN);
    const name = route.parts.at(-1 - distance);
    if (distance === -1 || route.parts.every((part) => COMMON.test(part) || !isPlain(part))) {
      others.push(route);
      continue;
    }
    while (byDistance.length <= distance) byDistance.push(new Map());
    const known = byDistance[distance]!.get(name!);
    if (known) known.push(route);
    else byDistance[distance]!.set(name!, [route]);
  }
  return {
    byDistance: byDistance.map((byName) => ({
      byName,
      byWord: groupBy(byName.keys(), (name) => wordsOf(name)[0] ?? ''),
    })),
    others,
  };
}

const isAsGood = (one: Likeness, other: Likeness): boolean =>
  one.said === other.said && one.same === other.same && one.near === other.near && one.isOne === other.isOne;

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
        right.said - left.said ||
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
  const rows = readCalls(
    db,
    `k.hands IN (1, 2) AND (k.key LIKE '%/%' OR k.name LIKE '@%' OR k.name = 'page' OR ${isRequest}) ORDER BY k.id`,
  );
  const tests = new Set([...new Set(rows.map(({ file }) => file))].filter(isTest));
  const calls = rows.filter(({ file }) => !tests.has(file));
  const decorators = groupBy(
    calls.filter(({ name, key }) => name.startsWith('@') && key !== ''),
    ({ documentId }) => documentId,
  );
  const pages = groupBy(calls.filter(isPage), ({ documentId }) => documentId);
  return calls.flatMap((call) => {
    if (isPage(call)) return pageRoute(call, pages.get(call.documentId)!);
    if (methodOf(call) !== undefined && call.name.startsWith('@'))
      return decoratedRoute(call, decorators.get(call.documentId) ?? []);
    return call.key.includes('/') || isRouted(call) ? { call, parts: partsOf(call.key), place: call.file } : [];
  });
}

/** In `{ path: '/shop', children: [{ path: 'cart', component: Cart }] }` the inner one is `/shop/cart`. */
function pageRoute(call: TextCall, pages: readonly TextCall[]): Route {
  const above = pages.filter((one) => isAround(one, call)).map(({ key }) => key);
  const whole = call.key.startsWith('/') ? call.key : [...above, call.key].join('/');
  return { call, parts: partsOf(whole), place: call.file };
}

function decoratedRoute(call: TextCall, decorators: readonly TextCall[]): Route {
  const above = decorators.filter((one) => isAround(one, call));
  // Those of a class stand in the order in which they are written, and the one with the path is mostly the last.
  const prefix = (above.find(({ name }) => ROUTER.test(name)) ?? above.at(-1))?.key ?? '';
  const from = partsOf(prefix, true);
  const isWhole = from.length > 0 && !from.includes(UNKNOWN);
  return { call, parts: [...from, ...partsOf(call.key)], isWhole, place: `${call.file} ${prefix}` };
}

/** `router.post('members.list', …)` answers requests, and `cache.get('list', …)` does not. */
const ROUTED = /(?:router|routes?|app|server)\.\w+$/i;
export const isRouted = ({ name }: TextCall): boolean => ROUTED.test(name);

export const isPage = ({ name }: TextCall): boolean => name === PAGE;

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
  return partsOfPath(key);
}

/** The parts of the path below which a call hands something on, or nothing when that is no path. */
export const partsOfCall = (db: ScipDatabase, call: TextCall): readonly string[] | undefined =>
  BY_DOCUMENT.get(db, () => groupBy(routesOf(db).filter(saysSomething), (route) => route.call.documentId))
    .get(call.documentId)
    ?.find((route) => isSameCall(route.call, call))?.parts;
const BY_DOCUMENT = createPerDbValue<ReadonlyMap<number, readonly Route[]>>();

/** Whether a part of a route is one of a path. */
const isPart = (part: string, asked: string | undefined): boolean =>
  asked !== undefined && (part === UNKNOWN ? isWord(asked) : fits(part, asked));

function likeness(wanted: readonly string[], { parts, place }: Route): Omit<Likeness, 'isOne'> {
  const [end, start] = [inCommon(wanted.toReversed(), parts.toReversed()), inCommon(wanted, parts)];
  const best = start.same > end.same ? start : end;
  const isEnd = end.length === parts.length;
  const other = wanted.length + parts.length - 2 * best.length;
  if (!isEnd) return { isEnd, same: best.same, said: best.said, near: 0, isWithin: false, other };
  const words = wordsOf(place);
  const all = wanted.filter((_, at) => isUnknown(parts.at(at - wanted.length)));
  const before = all.filter((part) => !COMMON.test(part));
  const unnamed = before.toReversed().findIndex((part) => !names(words, part));
  const isWithin = all.some((part) => COMMON.test(part) && names(words, part));
  const near = unnamed === -1 ? before.length : unnamed;
  return { isEnd, same: end.same, said: end.said, near, isWithin, other };
}

/** What the paths of a whole server begin with, which says little about one of them. */
const COMMON = /^(?:api|rest|v\d+)$/;

/** Whether a part says what it is, unlike `7` and `:id`. */
const isWord = (part: string): boolean => /^[a-z]/.test(part);

function inCommon(
  wanted: readonly string[],
  parts: readonly string[],
): Pick<Likeness, 'same' | 'said'> & { length: number } {
  const until = parts.findIndex((part, at) => !isPart(part, wanted[at]));
  const common = until === -1 ? parts : parts.slice(0, until);
  const same = common.filter((part) => part !== UNKNOWN && !isOpen(part));
  return { same: same.length, said: same.filter((part) => !COMMON.test(part)).length, length: common.length };
}
