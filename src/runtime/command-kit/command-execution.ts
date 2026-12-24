import type { ScipDatabase } from '../../storage/db.js';
import { withDb } from '../project/cli-context.js';
import { render, type ReportSection } from './render.js';
import type { CommandHandler } from './command-descriptor-types.js';
import { printJson } from './json-output.js';

export type CommandOptions = Record<string, unknown>;

export interface CommandContext {
  db: ScipDatabase;
  args: readonly unknown[];
  opts: CommandOptions;
}

/** A command that asks the index one question and prints the answer as text or as JSON. */
export interface ReportCommandSpec<Result> {
  commandName: string;
  query: (ctx: CommandContext) => Result;
  /** What to print instead when there is nothing to report. */
  emptyMessage?: (result: Result, ctx: CommandContext) => string | undefined;
  before?: (result: Result, ctx: CommandContext) => void;
  render: (result: Result, ctx: CommandContext) => void;
  /** The result for other programs, when it differs from what the query returns. */
  toJson?: (result: Result, ctx: CommandContext) => unknown;
  /** Runs for text and for JSON; sets the exit code. */
  after?: (result: Result, ctx: CommandContext) => void;
}

export type SectionedReportCommandSpec<Result> = Omit<ReportCommandSpec<Result>, 'render'> & {
  sections: (result: Result, ctx: CommandContext) => readonly ReportSection[];
};

export function dbCommand(run: (ctx: CommandContext) => void): CommandHandler {
  return (...rawArgs) => {
    const { args, opts } = splitCommanderActionArgs(rawArgs);
    withDb((db) => run({ db, args, opts }));
  };
}

export function reportCommand<Result>(spec: ReportCommandSpec<Result>): CommandHandler {
  return dbCommand((ctx) => {
    const result = spec.query(ctx);
    const empty = spec.emptyMessage?.(result, ctx);
    if (ctx.opts['json']) printJson(spec.commandName, ctx.args, ctx.opts, spec.toJson?.(result, ctx) ?? result);
    else if (empty) render.empty(empty);
    else {
      spec.before?.(result, ctx);
      spec.render(result, ctx);
    }
    spec.after?.(result, ctx);
  });
}

export function sectionedReportCommand<Result>({
  sections,
  ...spec
}: SectionedReportCommandSpec<Result>): CommandHandler {
  return reportCommand({ ...spec, render: (result, ctx) => render.sectionedReport(sections(result, ctx)) });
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
