/** Finds the code that asks for some place by a text, without a look at what all other texts lead to. */
import { groupBy } from '../domain/group-by.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache, createPerDbValue } from '../storage/per-db-cache.js';
import { askedPath } from './asked-path.js';
import { answersOf, fileRouteOf, pathsOf } from './file-routes.js';
import { handedBy } from './handed.js';
import { isOnlyHeld } from './held-paths.js';
import { isKnown, type KnownPlace } from './known-places.js';
import { sent } from './messages.js';
import { isPageCode, type Place } from './places.js';
import { partsOfCall } from './route-lookup.js';
import { fits, isNamed, isPutIn, isRest, partsOfPath } from './route-path.js';
import { answersTo, asAsk, type Ask } from './text-asks.js';
import { IS_CALLED, isTest, readCalls, type TextCall } from './text-lookup.js';

/** What asks for each of some places by a text. */
export function asksFor(db: ScipDatabase, places: readonly Place[]): Map<string, Ask[]> {
  const result = new Map<string, Ask[]>();
  for (const place of places) {
    const asks = asksNear(db, place).filter(
      (ask) => answersTo(db, ask).some((answer) => isPart(answer.place, place)) && !isOnlyHeld(db, ask),
    );
    if (asks.length > 0) result.set(place.id, asks);
  }
  return result;
}

/**
 * The innermost code around a place that something asks for by a text, short of what people know by its name. In
 * `function start(app) { app.get('/pay', pay) }`, whoever asks for `/pay` leads to `pay`, and whoever calls `start` does not.
 */
export function askedAround(db: ScipDatabase, from: Place): KnownPlace | null {
  const within: string[] = [];
  for (let place: Place | null = from; place; place = place.around) {
    if ((place.kind === 'handed' || place.kind === 'given') && isAsked(db, place)) return { place, within };
    if (isKnown(db, place)) return null;
    if (place.kind !== 'handed') continue;
    if (isPageCode(place)) return null;
    within.unshift(place.name);
  }
  return null;
}

const isAsked = (db: ScipDatabase, place: Place): boolean =>
  IS_ASKED.get(db, place.id, () => {
    const asks = asksFor(db, [place]).get(place.id) ?? [];
    return asks.some(({ call }) => !isTest(call.file));
  });
const IS_ASKED = createPerDbCache<string, boolean>();

/** A file has all the answers in it. */
const isPart = (answer: Place, place: Place): boolean =>
  answer.id === place.id || (place.kind === 'file' && answer.file === place.file);

/** All that may lead to a place, going by its text alone. */
function asksNear(db: ScipDatabase, place: Place): Ask[] {
  const route = fileRouteOf(db, place.file);
  if (route) {
    const isAnswer = place.kind === 'file' || answersOf(db, route).some((answer) => isPart(answer.place, place));
    return isAnswer ? asksForPaths(db, pathsOf(route), true) : [];
  }
  const handed = HANDED.get(db, place.documentId, () => {
    const calls = readCalls(db, 'k.document_id = ? AND k.hands IN (1, 2, 3)', place.documentId);
    return groupBy(calls, (call) => handedBy(db, call).place.id);
  });
  const own = place.kind === 'file' ? [...handed.values()].flat() : (handed.get(place.id) ?? []);
  const paths = own.flatMap((call) => {
    const parts = partsOfCall(db, call);
    return parts ? [parts] : [];
  });
  const messages = own.flatMap(({ key }) => sentBy(db).get(key) ?? []);
  return [...asksForPaths(db, paths, false), ...messages.map(asAsk)];
}
/** What calls of a file hand on, with those calls. */
const HANDED = createPerDbCache<number, ReadonlyMap<string, readonly TextCall[]>>(1024);

const sentBy = (db: ScipDatabase): ReadonlyMap<string, readonly TextCall[]> =>
  SENT.get(db, () => groupBy(sent(db), ({ key }) => key));
const SENT = createPerDbValue<ReadonlyMap<string, readonly TextCall[]>>();

interface Asked {
  ask: Ask;
  /** The parts of each path that it may stand for. */
  paths: string[][];
  /** Its path may begin with something that nobody knows. */
  isOpenEnded: boolean;
}

/** All that asks for a path, by the last part of that. */
const askedByEnd = (db: ScipDatabase): ReadonlyMap<string, readonly Asked[]> =>
  ASKED.get(db, () => {
    const calls = readCalls(db, `k.hands != ? AND k.key LIKE '%/%' AND k.name NOT LIKE '@%'`, IS_CALLED);
    const all = calls.flatMap((call) => {
      const asked = askedPath(call);
      if (!asked) return [];
      const paths = asked.paths.map(partsOfPath);
      return [...new Set(paths.map((parts) => parts.at(-1) ?? ''))].map((end) => ({
        end,
        asked: {
          ask: asAsk(call),
          paths: paths.filter((parts) => (parts.at(-1) ?? '') === end),
          isOpenEnded: asked.isLink || asked.before.length > 0,
        },
      }));
    });
    return new Map([...groupBy(all, ({ end }) => end)].map(([end, some]) => [end, some.map(({ asked }) => asked)]));
  });
const ASKED = createPerDbValue<ReadonlyMap<string, readonly Asked[]>>();

/** What may ask for one of some paths. Where those are whole, only what is open-ended can ask for less. */
function asksForPaths(db: ScipDatabase, routes: readonly (readonly string[])[], areWhole: boolean): Ask[] {
  const found = new Set<Ask>();
  for (const parts of routes)
    for (const [end, all] of askedByEnd(db)) {
      if (!mayEnd(parts.at(-1) ?? '', end)) continue;
      for (const { ask, paths, isOpenEnded } of all)
        if (paths.some((path) => mayAnswer(parts, path, areWhole && !isOpenEnded))) found.add(ask);
    }
  return [...found];
}

/** Whether something may be asked for by the last part of a path. `/${kind}` may be anything. */
const mayEnd = (part: string, asked: string): boolean =>
  part === asked || isRest(part) || isPutIn(asked) || part === '' || asked === '' || fits(part, asked);

/** Whether a route and a path end alike, as far as both go. */
function mayAnswer(parts: readonly string[], asked: readonly string[], isWhole: boolean): boolean {
  const rest = parts.findIndex(isRest);
  if (rest !== -1) {
    const last = parts.slice(0, rest).findLast(isNamed);
    return !isWhole || last === undefined || asked.some((part) => fits(last, part));
  }
  if (isWhole && parts.length !== asked.length) return false;
  for (let back = 2; back <= Math.min(parts.length, asked.length); back += 1) {
    const part = parts.at(-back)!;
    // The text of a constant may stand elsewhere.
    if (!fits(part, asked.at(-back)!) && /\w/.test(part)) return false;
  }
  return true;
}
