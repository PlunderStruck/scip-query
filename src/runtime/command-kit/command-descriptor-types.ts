export type CommandOptionParser = (value: string, previous: unknown) => unknown;
export type CommandHandler = (...args: unknown[]) => void | Promise<void>;

export interface CommandOption {
  flags: string;
  description: string;
  parser?: CommandOptionParser;
  defaultValue?: unknown;
  /** Set as well when this one is given. */
  implies?: Readonly<Record<string, unknown>>;
}

/** The headings of the help, in the order they are printed. */
export const COMMAND_GROUPS = ['Find your way', 'Before and after a change', 'Clean up', 'Index and setup'] as const;

export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export interface CommandDescriptor {
  id: string;
  /** The name with its arguments, as the help shows it. */
  command: string;
  description: string;
  /** Internal commands have none and are not listed. */
  group?: CommandGroup;
  options?: readonly CommandOption[];
  examples?: readonly string[];
  handler: CommandHandler;
}
