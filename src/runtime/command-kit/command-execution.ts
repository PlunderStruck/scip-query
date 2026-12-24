import type { ScipDatabase } from '../../storage/db.js';
import { withDb } from '../project/cli-context.js';
import { printLines } from './render.js';
import type { CommandDescriptor, CommandHandler } from './command-descriptor-types.js';
import { withJsonOptions } from './command-spec-builders.js';
import { printJson } from './json-output.js';

export type CommandOptions = Record<string, unknown>;

export interface CommandContext {
  db: ScipDatabase;
  args: readonly unknown[];
  opts: CommandOptions;
}

/** A command that asks the index one question and prints the answer as text or as JSON. */
interface QuerySpec<Result> {
  query: (ctx: CommandContext) => Result;
  /**
   * The lines to print, or nothing when it printed something else itself. An agent pays for every word of them, so they
   * hold what the reader does next with, say how much they leave out, and leave the rest to `--full` and `--json`.
   */
  text: (result: Result, ctx: CommandContext) => readonly string[] | void;
  /** The result for other programs, when it differs from what the query returns. */
  toJson?: (result: Result, ctx: CommandContext) => unknown;
  /** Runs for text and for JSON; sets the exit code. */
  after?: (result: Result, ctx: CommandContext) => void;
}

export function dbCommand(run: (ctx: CommandContext) => void): CommandHandler {
  return (...rawArgs) => {
    const { args, opts } = splitCommanderActionArgs(rawArgs);
    withDb((db) => run({ db, args, opts }));
  };
}

export function queryCommand<Result>(
  metadata: Omit<CommandDescriptor, 'handler'>,
  { query, text, toJson, after }: QuerySpec<Result>,
): CommandDescriptor {
  return {
    ...metadata,
    options: withJsonOptions(metadata.options),
    handler: dbCommand((ctx) => {
      const result = query(ctx);
      if (ctx.opts['json']) printJson(metadata.id, ctx.args, ctx.opts, toJson ? toJson(result, ctx) : result);
      else {
        const lines = text(result, ctx) ?? [];
        const asked = ctx.opts['full'] || numberOptionValue(ctx.opts, 'limit') !== undefined;
        printLines(asked ? lines : readable(lines));
      }
      after?.(result, ctx);
    }),
  };
}

/**
 * Characters printed unless somebody asks for more. The lists of a command end long before, but lines can be long.
 * Agents see only the start of an output that is much longer than this, and nothing tells them how much is missing.
 */
const MOST = 24_000;
const LONGEST_LINE = 4_000;

function readable(lines: readonly string[]): readonly string[] {
  let room = MOST;
  const shown = lines
    .map((line) =>
      line.length <= LONGEST_LINE
        ? line
        : `${line.slice(0, LONGEST_LINE)}… ${line.length - LONGEST_LINE} more characters (--full)`,
    )
    .filter((line) => (room -= line.length + 1) >= 0);
  const missing = lines.length - shown.length;
  return missing === 0 ? shown : [...shown, `… ${missing} more lines (--full)`];
}

export function stringArg(args: readonly unknown[], index: number): string {
  return String(args[index]);
}

export function stringArrayArg(args: readonly unknown[], index: number): string[] {
  const value = args[index];
  return typeof value === 'string' ? [value] : strings(value);
}

export function optionalStringArg(args: readonly unknown[], index: number): string | undefined {
  const value = args[index];
  return typeof value === 'string' ? value : undefined;
}

export function stringOptionValue(opts: CommandOptions, key: string): string | undefined {
  const value = opts[key];
  return typeof value === 'string' ? value : undefined;
}

export function numberOptionValue(opts: CommandOptions, key: string): number | undefined {
  const value = opts[key];
  return typeof value === 'number' ? value : undefined;
}

export function booleanOptionValue(opts: CommandOptions, key: string): boolean {
  return Boolean(opts[key]);
}

export function stringArrayOptionValue(opts: CommandOptions, key: string): string[] {
  return strings(opts[key]);
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Rows to print: all with --full, else --limit, else the usual number. */
export function rowLimit(opts: CommandOptions, usual: number): number {
  const limit = numberOptionValue(opts, 'limit');
  if (!opts['full']) return limit ?? usual;
  if (limit !== undefined) throw new Error('Give --full or --limit, not both.');
  return Infinity;
}

/** Commander passes the arguments, then the options, then the command itself. */
const splitCommanderActionArgs = (rawArgs: readonly unknown[]): { args: readonly unknown[]; opts: CommandOptions } => ({
  args: rawArgs.slice(0, -2),
  opts: commandOptions(rawArgs.at(-1)),
});

/** The options of a command and those given before its name. */
export function commandOptions(value: unknown): CommandOptions {
  if (!value || typeof value !== 'object') return {};
  const command = value as { optsWithGlobals?: () => CommandOptions };
  return typeof command.optsWithGlobals === 'function' ? command.optsWithGlobals() : (value as CommandOptions);
}
