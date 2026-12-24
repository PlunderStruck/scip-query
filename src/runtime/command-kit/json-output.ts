import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { cliVersion } from '../../platform/cli-version.js';
import { writeSerializedJson } from '../../platform/terminal-output.js';

export const CLI_JSON_KIND = 'scip-query-result' as const;
/** Raised when a field of the wrapper changes its meaning or goes away. */
export const CLI_JSON_SCHEMA_VERSION = 2 as const;

/** What every command prints with --json. */
export interface CliJsonResult<Result = unknown> {
  kind: typeof CLI_JSON_KIND;
  schemaVersion: typeof CLI_JSON_SCHEMA_VERSION;
  producer: { name: 'scip-query'; version: string };
  command: string;
  args: readonly unknown[];
  options: Readonly<Record<string, unknown>>;
  /** Defined by the command. Lines are counted from one, as editors do. */
  result: Result;
}

/** Options that say how to print the result, not what it is. */
const PRESENTATION = new Set(['json', 'compact', 'resultOnly', 'jsonOutput']);

export function printJson(
  command: string,
  args: readonly unknown[],
  options: Readonly<Record<string, unknown>>,
  result: unknown,
): void {
  const whole: CliJsonResult = {
    kind: CLI_JSON_KIND,
    schemaVersion: CLI_JSON_SCHEMA_VERSION,
    producer: { name: 'scip-query', version: cliVersion },
    command,
    args: args.flat().filter((arg) => arg !== undefined),
    options: Object.fromEntries(Object.entries(options).filter(([name]) => !PRESENTATION.has(name))),
    result,
  };
  const text = JSON.stringify(options['resultOnly'] ? (result ?? null) : whole, null, options['compact'] ? 0 : 2);
  const path = options['jsonOutput'];
  if (typeof path === 'string') writeWholeFile(resolve(path), `${text}\n`);
  else writeSerializedJson(text);
}

/** A reader sees the old file or the new one, never a part. */
function writeWholeFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  console.log(`Wrote ${path} (${Buffer.byteLength(text)} bytes)`);
}

const LINES = new Set(['line', 'startLine', 'endLine']);

/** The index counts lines from zero. */
export function linesFromOne(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(linesFromOne);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      LINES.has(key) && typeof inner === 'number' ? inner + 1 : linesFromOne(inner),
    ]),
  );
}
