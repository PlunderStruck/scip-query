/** Finds the calls that hand something on under a text, such as `router.post('/pay', …)`, by that text. */
import { classifyFile } from '../domain/file-kind.js';
import type { ScipDatabase } from '../storage/db.js';

export interface TextCall {
  /** What is called, as in `router.post`. */
  name: string;
  key: string;
  documentId: number;
  file: string;
  /** Where what it hands on stands. Zero-based. */
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
}

/** `/pay`, `/members/:id` and `post('/pay')`, which no symbol is called. */
const NO_SYMBOL = /^\/|:\/\/|\/[:*{[]|\w\(["'`]/;

/** `Store.load` and `run()`, which a symbol is more often called than a call hands something on under. */
const NAME = /^[\w$.#]+(?:\(\))?$/;

export const isNoSymbol = (text: string): boolean => NO_SYMBOL.test(text.trim());
export const isName = (text: string): boolean => NAME.test(text.trim());

/** `/pay`, `post('/pay')` and `router.post('/pay')` all mean the same calls. */
function parseText(text: string): { name: string; key: string } {
  const [, name = '', key = ''] = /^(?:([\w.$@]+)\()?["'`]?(.*?)["'`]?\)?$/s.exec(text.trim()) ?? [];
  return { name, key };
}

const isCalled = (one: TextCall, name: string): boolean =>
  name === '' || one.name === name || one.name.endsWith(`.${name}`);

/** Those in tests come last. */
export function callsWithText(db: ScipDatabase, text: string): TextCall[] {
  const { name, key } = parseText(text);
  if (key === '') return [];
  const found = readCalls(db, 'k.key = ? ORDER BY k.hands, d.relative_path, k.id', key);
  return [...found.filter(({ file }) => !isTest(file)), ...found.filter(({ file }) => isTest(file))].filter((one) =>
    isCalled(one, name),
  );
}

/**
 * Calls whose texts have the most parts in common with a text, from its end or its beginning. A part such as `:id` can be
 * anything, so `https://pay.dev/members/7` finds `/members/:id`.
 */
export function callsWithTextLike(db: ScipDatabase, text: string, limit: number): TextCall[] {
  const wanted = partsOf(parseText(text).key);
  if (wanted.length === 0) return [];
  const like = readCalls(db, "k.key LIKE '%/%' ORDER BY k.id")
    .filter(({ file }) => !isTest(file))
    .map((call) => ({ call, ...likeness(wanted, partsOf(call.key)) }))
    .filter(({ same }) => same > 0)
    .sort((left, right) => right.whole - left.whole || right.same - left.same || left.other - right.other);
  return like
    .filter(({ whole }) => whole === like[0]!.whole)
    .slice(0, limit)
    .map(({ call }) => call);
}

const readCalls = (db: ScipDatabase, which: string, ...values: string[]): TextCall[] =>
  db.all<TextCall>(
    `SELECT k.name, k.key, k.start_line AS startLine, k.start_char AS startChar,
            k.end_line AS endLine, k.end_char AS endChar, d.relative_path AS file, d.id AS documentId
       FROM keyed_calls k JOIN documents d ON d.id = k.document_id WHERE ${which}`,
    ...values,
  );

const isTest = (file: string): boolean => classifyFile(file) === 'test';

const partsOf = (key: string): string[] =>
  key
    .replace(/^\w+:\/\/[^/]*/, '')
    .toLowerCase()
    .split('/')
    .filter(Boolean);

const isOpen = (part: string): boolean => /^[:*$]|[{[]/.test(part);

/** How many parts are the same in a row, whether that is all of them and the end of what is wanted, and how many are left over. */
function likeness(wanted: readonly string[], parts: readonly string[]) {
  const [end, start] = [inCommon([...wanted].reverse(), [...parts].reverse()), inCommon(wanted, parts)];
  const best = start.same > end.same ? start : end;
  return {
    whole: Number(end.length === parts.length && end.same > 0),
    same: best.same,
    other: wanted.length + parts.length - 2 * best.length,
  };
}

function inCommon(wanted: readonly string[], parts: readonly string[]): { same: number; length: number } {
  const until = parts.findIndex((part, at) => at >= wanted.length || !(part === wanted[at] || isOpen(part)));
  const common = until === -1 ? parts : parts.slice(0, until);
  return { same: common.filter((part) => !isOpen(part)).length, length: common.length };
}
