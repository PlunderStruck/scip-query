/**
 * Code that asks for other code by a text, such as `fetch('/api/pay')`, `<Link href="/pay">` or `tasks.trigger('send-email')`,
 * and the code that such a text leads to.
 */
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbCache } from '../storage/per-db-cache.js';
import { askedPath, isLong, type AskedPath } from './asked-path.js';
import { answersOf, fileRoutesEnding, fileRoutesFor, type FileRoute } from './file-routes.js';
import { handedBy, routes } from './handed.js';
import { isSent, waitingFor } from './messages.js';
import type { Place, Position } from './places.js';
import { callsAnswering, isPage, partsOfCall } from './route-lookup.js';
import { fits, isNamed, isPutIn, partsOfPath } from './route-path.js';
import { IS_CALLED, isSameCall, readCalls, type TextCall } from './text-lookup.js';

export interface Ask extends Position {
  call: TextCall;
}

/** What a text leads to: a file with a route of its own, or a call that has the text or how it ends. */
type Target = { route: FileRoute; method: string | undefined; isLink: boolean } | { call: TextCall };

export interface Answer {
  place: Place;
  /** A page only shows what it has once somebody goes there. */
  isPage: boolean;
}

/** More answers than this to one path say nothing. */
const MOST = 5;

export const asAsk = (call: TextCall): Ask => ({ call, line: call.startLine, character: call.startChar });

const ASKS = createPerDbCache<number, readonly Ask[]>(1024);

/** Calls and attributes of a file that ask for something by a text. */
export const asksIn = (db: ScipDatabase, documentId: number): readonly Ask[] =>
  ASKS.get(db, documentId, () => {
    const calls = readCalls(db, 'k.document_id = ? AND k.hands != ? AND k.key IS NOT NULL', documentId, IS_CALLED);
    return calls.filter((call) => askedPath(call) !== null || isSent(call)).map(asAsk);
  });

/** The code that something asks for. */
export function answersTo(db: ScipDatabase, { call }: Ask): Answer[] {
  const targets = targetsOf(db, call);
  const byText = targets.flatMap((target) =>
    'call' in target ? [{ place: handedBy(db, target.call).place, isPage: isPage(target.call) }] : [],
  );
  const byFile = targets.flatMap((target) => {
    if ('call' in target) return [];
    const { route, method: asked, isLink } = target;
    // Nobody but the browser asks for what shows a page.
    const all = answersOf(db, route).filter(({ name }) => isLink || !route.isPage || name !== 'default');
    return all.map(({ place, method }) => ({ answer: { place, isPage: route.isPage }, method, asked }));
  });
  const same = byFile.filter(({ method, asked }) => asked === undefined || method === asked);
  const open = byFile.filter(({ method }) => method === undefined);
  // That a request without a method gets something is only a guess.
  const guessed = byFile.filter(({ asked }) => asked === 'get');
  const meant = [same, open, guessed].find((some) => some.length > 0) ?? [];
  return [...byText, ...meant.map(({ answer }) => answer)];
}

function targetsOf(db: ScipDatabase, call: TextCall): Target[] {
  const asked = askedPath(call);
  if (asked) return addressees(db, call, asked);
  return call.hands === 0 ? waitingFor(db, call).map((one) => ({ call: one })) : [];
}

/** What answers the path that a call asks for. */
function addressees(db: ScipDatabase, call: TextCall, asked: AskedPath): Target[] {
  const { method, isLink, isRequest } = asked;
  const own = call.hands === 0 ? 'no' : routes(db, handedBy(db, call));
  if (own === 'surely') return [];
  // Of two that may each be either, nobody knows which answers the other.
  const enough = own === 'no' ? ['surely', 'maybe'] : ['surely'];
  const some = <T>(all: readonly T[], target: (one: T) => Target): Target[] =>
    all.length <= MOST ? all.map(target) : [];
  const byFile = (route: FileRoute): Target => ({ route, method, isLink: !isRequest });
  for (const [at, path] of asked.paths.entries()) {
    const files = fileRoutesFor(db, path, call.file).filter((route) => {
      // Files say their own paths in messages.
      if (!isLink && !isRequest && (route.file === call.file || (at > 0 && route.path.includes('[...')))) return false;
      return isLink || ((!isRequest || !route.isPage || route.answers.length > 1) && says(route.parts, path));
    });
    if (files.length > 0) return some(files, byFile);
    const calls = callsAnswering(
      db,
      path,
      method,
      (one) => mayAnswer(db, one, call, path, asked) && enough.includes(routes(db, handedBy(db, one))),
    );
    if (calls.length > 0) return some(calls, (one) => ({ call: one }));
  }
  const { before } = asked;
  const isOpenEnded = before.length > 0 || (isLink && call.key.startsWith('/'));
  return isOpenEnded ? some(fileRoutesEnding(db, asked.paths[0]!, { before, near: call.file }), byFile) : [];
}

/** Whether a call that has a path, or how it ends, is of the kind that another one asks for. */
function mayAnswer(
  db: ScipDatabase,
  one: TextCall,
  call: TextCall,
  path: string,
  { isRequest, isVague }: AskedPath,
): boolean {
  if (isSameCall(one, call)) return false;
  if (isPage(one) ? isRequest || isOfApi(path) : isVague && !isLong(path)) return false;
  return !isVague || (one.file !== call.file && says(partsOfCall(db, one) ?? [], path));
}

const isOfApi = (path: string): boolean => /^\/?api\//.test(path);

/** Whether a route has more in common with a path than how long it is, which `/[user]/[page]` has with any two parts. */
function says(route: readonly string[], path: string): boolean {
  const asked = partsOfPath(path);
  return route.some((part) => part !== 'api' && isNamed(part) && asked.some((one) => !isPutIn(one) && fits(part, one)));
}
