/** What a call such as `fetch(`${API}/members/${id}`)` or a link asks for: the path, as far as the code says it, and how. */
import { isOpen, partsOfPath, wordsOf } from './route-path.js';
import { methodOf, type TextCall } from './text-lookup.js';

export interface AskedPath {
  /** Paths that it may stand for, the likeliest first. What is put in is `{}` with the words of its name, as in `{member id}`. */
  paths: string[];
  /** Words of the path that is put in before it, such as `members` for `${membersPath(id)}/orders`. */
  before: readonly string[];
  method: string | undefined;
  /** People follow it, or are sent there. */
  isLink: boolean;
  /** Code sends it. What is neither, such as `join('/pay')`, may be anything. */
  isRequest: boolean;
  /** It only stands somewhere, as in `return '/pay'` and `{ url: '/pay' }`, and has to say more to be one. */
  isVague: boolean;
}

const LINKS =
  /^(?:to|pathname|action|formAction|push|replace|navigate|redirect\w*|goto|visit|dismissTo|prefetch|revalidatePath)$|href|link/i;
/** Functions of frameworks that nobody knows. */
const DECLARES = /^(?:mount|use|on|set|route|handle|register|define|add)(?![a-z])/;
/** Keys of what a path is compared with, or shown as. */
const NO_LEAD = /^(?:source|src|matcher|pattern|regex|example|base)$/;
/** `isWithin('/members')` */
const COMPARES = /^(?:is|has|match(?:es)?|assert|expect|should)(?![a-z])/;
const REQUESTS = /fetch|get|post|put|patch|delete|request|api|swr|query|http/i;

/** What the name of a call or a key says about the path that it has. */
interface Manner extends Pick<AskedPath, 'isLink' | 'isRequest' | 'isVague'> {
  /** The last part of the name. */
  last: string;
  isKnown: boolean;
}

function mannerOf(name: string): Manner {
  const [, last = '', colon] = /(\w*)(:?)$/.exec(name)!;
  const isLink = LINKS.test(last);
  const isVague = !isLink && (name === '' || colon === ':');
  const isRequest = !isLink && !isVague && REQUESTS.test(last);
  return { last, isLink, isVague, isRequest, isKnown: isLink || isRequest };
}

/** `null` for a sentence, a module, the name of an event such as `shop/paid`, and an address of somebody else. */
export function askedPath(call: TextCall): AskedPath | null {
  const { name, key } = call;
  if (!key.includes('/') || name.startsWith('@')) return null;
  const manner = mannerOf(name);
  const said = isDeclared(call, manner) ? null : saidPath(key, manner);
  if (!said || isOnlyNamed(said.path, manner)) return null;
  const { isLink, isRequest, isVague, last } = manner;
  const method = methodAsked(call, manner);
  const isShort = isVague && !isLong(said.path);
  if (isShort && isOfAnybody(last, method)) return null;
  return { paths: likely(said.path, isLink || isShort), before: said.before, method, isLink, isRequest, isVague };
}

/** `{ url: '/users' }` may be of anybody's server. */
const isOfAnybody = (key: string, method: string | undefined): boolean =>
  method !== undefined || /ur[il]|endpoint/i.test(key);

/** `describe('/pay', () => …)` and `mount('/pay', pay)`, unlike `read('/pay', schema)` */
const isDeclared = ({ hands }: TextCall, { isKnown, last }: Manner): boolean =>
  !isKnown && (hands === 1 || (hands === 2 && DECLARES.test(last)));

/** `{ source: '/old', destination: '/new' }`, and `/members/[id]`, which is what a route is called. */
const isOnlyNamed = (path: string, { isKnown, last }: Manner): boolean =>
  !isKnown && (NO_LEAD.test(last) || COMPARES.test(last) || /\/(?::|\[)/.test(path));

function methodAsked(call: TextCall, { isLink, isVague, last }: Manner): string | undefined {
  if (call.method || isVague) return call.method;
  return isLink ? 'get' : (methodOf(call) ?? verbIn(last));
}

/** The path that a text says, and the words of what is put in before it. */
function saidPath(key: string, manner: Manner): (Pick<AskedPath, 'before'> & { path: string }) | null {
  const text = withoutServer(key);
  if (/[\s<](?![^{}]*\})/.test(text)) return null;
  const [, before = '', path = ''] = /^(\{[^}]*\}(?=\/|$))?(.*)$/s.exec(text)!;
  const isAfterPath = /path|route|prefix/i.test(before);
  const isWhole = text.startsWith('/') || isAfterPath || path.startsWith('/api/');
  if (!isWhole && !isRelative(text, manner)) return null;
  const isRoot = text === '/' && manner.isLink;
  return partsOfPath(path).length > 0 || isRoot ? { path, before: isAfterPath ? wordsOf(before) : [] } : null;
}

/** Whether a path says enough to be one even where nothing else says that it is. */
export const isLong = (path: string): boolean => partsOfPath(path).filter((part) => !isOpen(part)).length > 1;

/** `members/list` and `{api}/members/{id}`, unlike `text:a/b`. */
const RELATIVE = /^(?:\{[^}]*\}|[\w.~%-])(?:\{[^}]*\}|[\w.~%@/-])*$/;
const isRelative = (text: string, { isKnown, last }: Manner): boolean =>
  (isKnown || last === 'URL') && RELATIVE.test(text);

/** What is put into a text, however deep, as in `${encode({ id })}`. */
const PUT_IN = /\$\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}?/g;

/** A path without its server and its query. Folders such as `(shop)` are not in a path. */
const withoutServer = (key: string): string =>
  key
    .replace(PUT_IN, (_, name: string) => `{${wordsOf(name).join(' ')}}`)
    .replace(/^http:\/\/[^/]*/, '')
    .replace(/[?#].*$/s, '')
    .replace(/\/\([^/()]*\)(?=\/|$)/g, '')
    .replace(/^$/, key.startsWith('/') ? '/' : '');

function likely(path: string, isLink: boolean): string[] {
  // `/members${query}` puts nothing into the path itself.
  const paths = /[^/]\{[^}]*\}$/.test(path) ? [path.replace(/\{[^}]*\}$/, ''), path] : [path];
  // A client is told once that all of its paths begin with `/api`.
  return isLink || /^\/?api\//.test(path) ? paths : paths.flatMap((one) => [one, `/api/${one}`]);
}

const VERB =
  /(?:^|(?<=[a-z\d_]))(?:Get|Post|Put|Patch|Delete|Del|Remove)(?![a-z])|^(?:get|post|put|patch|delete|del|remove)(?![a-z])/;

/** `post` for `apiPost` and `postJson`, but nothing for `target`. */
const verbIn = (name: string): string | undefined =>
  VERB.exec(name)?.[0]
    .toLowerCase()
    .replace(/^(?:del|remove)$/, 'delete');
