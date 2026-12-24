import { InvalidArgumentError } from 'commander';
import { parseCliInteger } from '../query-invocation-policy.js';
import type { CommandOption, CommandOptionParser } from './command-descriptor-types.js';

const NUMBER_VALUE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

export const collectValues = ((value: string, previous: string[]) => [...previous, value]) as CommandOptionParser;

const integerFrom =
  (least: number, expected: string): CommandOptionParser =>
  (value) => {
    const parsed = parseCliInteger(value);
    if (parsed === null || parsed < least) throw new InvalidArgumentError(`Expected ${expected}, got "${value}".`);
    return parsed;
  };

export const parseNonNegativeInteger = integerFrom(0, 'a non-negative integer');
export const parsePositiveInteger = integerFrom(1, 'a positive integer');

/** A share of a whole, such as 0.8. */
export const parseShare: CommandOptionParser = (value) => {
  const parsed = NUMBER_VALUE.test(value) ? Number(value) : NaN;
  if (!(parsed >= 0 && parsed <= 1)) throw new InvalidArgumentError(`Expected a number from 0 to 1, got "${value}".`);
  return parsed;
};

export function option(
  flags: string,
  description: string,
  parser?: CommandOptionParser,
  ...defaultValue: [unknown?]
): CommandOption {
  return defaultValue.length > 0
    ? { flags, description, parser, defaultValue: defaultValue[0] }
    : { flags, description, parser };
}

/** Stands before the command as often as after it. */
export const JSON_FILE_OPTION = option(
  '--json-output <path>',
  'Write the JSON result to a file instead of printing it',
);

const JSON_OPTIONS: readonly CommandOption[] = [
  option('--json', 'Print the whole result as JSON'),
  { ...option('--result-only', 'JSON without what surrounds the result'), implies: { json: true } },
  { ...option('--compact', 'JSON on one line'), implies: { json: true } },
];

export const withJsonOptions = (options: readonly CommandOption[] = []): CommandOption[] => [
  ...options,
  ...JSON_OPTIONS,
];
