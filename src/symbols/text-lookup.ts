/** Finds the calls that hand something on under a text, such as `router.post('/pay', …)`, by that text. */
import { classifyFile } from '../domain/file-kind.js';
import type { ScipDatabase } from '../storage/db.js';

export interface TextCall {
  /** What is called, as in `router.post`. */
  name: string;
  /** Empty for `@Get()`. */
  key: string;
  documentId: number;
  file: string;
  /** Where what it hands on stands. Zero-based. */
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
  /** 0 for one that only asks for what the text stands for, 1 for code, 2 for names, and 3 for code around it that goes by the text. */
  hands: number;
  /** It names a constant that holds the text. */
  isByName: boolean;
  /** Of a request, in small letters, where something beside the text says so. */
  method?: string;
}

/** `hands` of what is called by its text, as in `task({ id: 'send-email', run() { … } })`. */
export const IS_CALLED = 3;

/** `hands` of what asks by the name of a constant, which is 0 everywhere but in the index. */
const BY_NAME = 4;
/** Of rows of `keyed_calls`, those that hand on nothing. */
export const ONLY_ASKS = `hands IN (0, ${BY_NAME})`;

/** `router.post('/pay')` */
export const keyedName = (name: string, key: string): string => `${name}(${key === '' ? '' : `'${key}'`})`;

export const isSameCall = (one: TextCall, other: TextCall): boolean =>
  one.documentId === other.documentId &&
  one.startLine === other.startLine &&
  one.startChar === other.startChar &&
  one.key === other.key;

/** What requests are made with, and functions such as `router.post` are called after. */
export const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

/** How a request is written, as in `POST /pay`. */
const REQUEST = new RegExp(`^(${METHODS.join('|')})\\s+(?=\\S*/)`, 'i');

/** `/pay`, `POST /pay`, `/members/:id` and `post('/pay')`, which no symbol is called. */
const NO_SYMBOL = /^\/|:\/\/|\/[:*{[]|\w\(["'`]/;

/** `Store.load` and `run()`, which a symbol is more often called than a call hands something on under. */
const NAME = /^[\w$.#]+(?:\(\))?$/;

export const isNoSymbol = (text: string): boolean => NO_SYMBOL.test(text.trim().replace(REQUEST, ''));
/** Of a request, such as `POST /pay` or `https://pay.dev/members/7`. */
export const isPath = (text: string): boolean => /^\/|^\w+:\/\//.test(text.trim().replace(REQUEST, ''));
export const isName = (text: string): boolean => NAME.test(text.trim());

export interface Wanted {
  name: string;
  key: string;
  /** Of a request, in small letters. */
  method: string | undefined;
}

/** `/pay`, `post('/pay')` and `router.post('/pay')` all mean the same calls, and so does `POST /pay`. */
export function parseText(text: string): Wanted {
  const [request = '', method] = REQUEST.exec(text.trim()) ?? [];
  const [, name = '', key = ''] =
    /^(?:([\w.$@]+)\()?["'`]?(.*?)["'`]?\)?$/s.exec(text.trim().slice(request.length)) ?? [];
  return { name, key, method: method?.toLowerCase() };
}

/** Those a name or a request can mean. `router.use('/pay')` takes a `POST` too, unless there is a `router.post('/pay')`. */
export function thoseMeant<T extends TextCall>(
  calls: readonly T[],
  { name, method }: Pick<Wanted, 'name' | 'method'>,
): T[] {
  const named = calls.filter((one) => name === '' || one.name === name || one.name.endsWith(`.${name}`));
  if (method === undefined) return named;
  const same = named.filter((one) => methodOf(one) === method);
  return same.length > 0 ? same : named.filter((one) => methodOf(one) === undefined);
}

/** `post` for `router.post` and `@Post`. */
export function methodOf({ name, method: said }: Pick<TextCall, 'name' | 'method'>): string | undefined {
  if (said) return said;
  const last = /\w+$/.exec(name)?.[0].toLowerCase();
  return METHODS.find((method) => method === last);
}

/** Those that only ask for it come last, and before them those in tests. */
export function callsWithText(db: ScipDatabase, text: string): TextCall[] {
  const wanted = parseText(text);
  if (wanted.key === '') return [];
  // Tests are called `describe('POST /pay')`.
  const keys = [wanted.key, text.trim(), ...METHODS.map((method) => `${method.toUpperCase()} ${wanted.key}`)];
  const found = readCalls(
    db,
    `k.key IN (SELECT value FROM json_each(?)) ORDER BY k.${ONLY_ASKS}, k.hands, d.relative_path, k.id`,
    JSON.stringify(keys),
  );
  const handing = found.filter(({ hands }) => hands !== 0);
  const [shipped, tests] = [false, true].map((isIn) => handing.filter(({ file }) => isTest(file) === isIn));
  return thoseMeant(
    [...(shipped!.length > 0 ? handing : found).filter((one) => !tests!.includes(one)), ...tests!],
    wanted,
  );
}

export function readCalls(db: ScipDatabase, which: string, ...values: (string | number)[]): TextCall[] {
  const calls = db.all<Omit<TextCall, 'isByName'>>(
    `SELECT k.name, coalesce(k.key, '') AS key, k.start_line AS startLine, k.start_char AS startChar,
            k.end_line AS endLine, k.end_char AS endChar, k.hands, d.relative_path AS file, d.id AS documentId
       FROM keyed_calls k JOIN documents d ON d.id = k.document_id WHERE ${which}`,
    ...values,
  );
  return calls.map((one) => {
    const isByName = one.hands === BY_NAME;
    const call = { ...one, hands: isByName ? 0 : one.hands, isByName };
    if (call.hands !== 0) return call;
    const { key, method } = parseText(call.key);
    return method ? { ...call, key, method } : call;
  });
}

export const isTest = (file: string): boolean => classifyFile(file) === 'test';
