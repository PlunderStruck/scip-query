/** What a call such as `router.post('/pay', …)` hands on under its text, and whether that answers requests. */
import type { ScipDatabase } from '../storage/db.js';
import { handedPlace, placesOf, type Place } from './places.js';
import { isPage, isRouted } from './route-lookup.js';
import { IS_CALLED, type TextCall } from './text-lookup.js';

export interface Handed {
  /** What has the text, such as a call of `router.post`, or `@Post` above a method. */
  call: TextCall;
  place: Place;
  /** Its text is only how the wanted one ends, as `/members/:id` is for `/api/members/7`. */
  isEnd: boolean;
}

export function handedBy(db: ScipDatabase, call: TextCall): Handed {
  const { documentId, file, startLine: line, startChar: character } = call;
  const places = placesOf(db, documentId, file);
  const at = { line, character };
  const place =
    call.hands === IS_CALLED ? (places.given(at) ?? places.at(at)) : handedPlace(db, documentId, file, call);
  return { call, place, isEnd: false };
}

/** How surely a call declares what answers requests: `router.get('/pay', pay)` does, and `api.get('/pay', pay)` may. */
export function routes(db: ScipDatabase, handed: Handed): 'surely' | 'maybe' | 'no' {
  const { call } = handed;
  if (call.hands === 0 || call.hands === IS_CALLED) return 'no';
  const says = routesByName(call);
  if (says !== 'maybe') return says;
  if (call.hands === 1) return 'surely';
  return isAnswer(db, handed) ? 'maybe' : 'no';
}

function routesByName(call: TextCall): 'surely' | 'maybe' | 'no' {
  const { name } = call;
  if (isPage(call) || name.startsWith('route.')) return 'surely';
  const [, owner = '', last = ''] = /(?:(\w+)\.)?(\w+)$/.exec(name) ?? [];
  if (!ANSWERS.test(last) || CLIENT.test(owner)) return 'no';
  if (name.startsWith('@') || isRouted(call)) return 'surely';
  return owner === '' ? 'no' : 'maybe';
}
/** `use` is for requests of all methods below a path. */
const ANSWERS = /^(?:get|post|put|patch|delete|del|head|options|all|any|use)$/i;
/** What requests are sent with, or caught in tests. */
const CLIENT = /^(?:\$|jquery|axios|https?|client|ky|got|superagent|request|rest|fetcher)$|client$/i;

/** `api.get('/pay', options)` in the client only asks for what `router.get('/pay', pay)` answers. */
export const isAnswer = (db: ScipDatabase, { call, place }: Handed): boolean =>
  call.hands !== 0 &&
  (place.kind === 'declaration' ||
    isRouted(call) ||
    placesOf(db, place.documentId, place.file).running.includes(place));
