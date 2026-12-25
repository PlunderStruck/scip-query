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
}

/** `router.post('/pay')` */
export const keyedName = (name: string, key: string): string => `${name}(${key === '' ? '' : `'${key}'`})`;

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
export function methodOf({ name }: Pick<TextCall, 'name'>): string | undefined {
  const last = /\w+$/.exec(name)?.[0].toLowerCase();
  return METHODS.find((method) => method === last);
}

/** Those in tests come last. */
export function callsWithText(db: ScipDatabase, text: string): TextCall[] {
  const wanted = parseText(text);
  if (wanted.key === '') return [];
  // Tests are called `describe('POST /pay')`.
  const found = readCalls(db, 'k.key IN (?, ?) ORDER BY k.hands, d.relative_path, k.id', wanted.key, text.trim());
  return thoseMeant(
    [...found.filter(({ file }) => !isTest(file)), ...found.filter(({ file }) => isTest(file))],
    wanted,
  );
}

export const readCalls = (db: ScipDatabase, which: string, ...values: string[]): TextCall[] =>
  db.all<TextCall>(
    `SELECT k.name, coalesce(k.key, '') AS key, k.start_line AS startLine, k.start_char AS startChar,
            k.end_line AS endLine, k.end_char AS endChar, d.relative_path AS file, d.id AS documentId
       FROM keyed_calls k JOIN documents d ON d.id = k.document_id WHERE ${which}`,
    ...values,
  );

export const isTest = (file: string): boolean => classifyFile(file) === 'test';
