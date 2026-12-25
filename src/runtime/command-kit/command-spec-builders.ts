import { InvalidArgumentError } from 'commander';
import type { CommandOption, CommandOptionParser } from './command-descriptor-types.js';

const NUMBER_VALUE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

export const collectValues = ((value: string, previous: string[]) => [...previous, value]) as CommandOptionParser;

export const parsePositiveInteger: CommandOptionParser = (value) => {
  const parsed = /^[+-]?\d+$/u.test(value) ? Number(value) : NaN;
  if (!(Number.isSafeInteger(parsed) && parsed >= 1))
    throw new InvalidArgumentError(`Expected a positive integer, got "${value}".`);
  return parsed;
};

/** A share of a whole, such as 0.8. */
export const parseShare: CommandOptionParser = (value) => {
  const parsed = NUMBER_VALUE.test(value) ? Number(value) : NaN;
  if (!(parsed >= 0 && parsed <= 1)) throw new InvalidArgumentError(`Expected a number from 0 to 1, got "${value}".`);
  return parsed;
};

/** One of a few words. */
export const parseOneOf =
  (words: readonly string[]): CommandOptionParser =>
  (value) => {
    if (words.includes(value)) return value;
    throw new InvalidArgumentError(`Expected one of ${words.join(', ')}, got "${value}".`);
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
];

export const withJsonOptions = (options: readonly CommandOption[] = []): CommandOption[] => [
  ...options,
  ...JSON_OPTIONS,
];
