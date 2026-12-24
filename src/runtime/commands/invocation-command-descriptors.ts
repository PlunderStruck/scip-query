import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';

/** The commands asked for most, which start sooner when the others are not loaded. */
const DIRECT_NAVIGATION_COMMANDS = new Set(['code', 'outline', 'refs']);

export async function loadInvocationCommandDescriptors(
  commandName: string | undefined,
): Promise<readonly CommandDescriptor[]> {
  if (commandName !== undefined && DIRECT_NAVIGATION_COMMANDS.has(commandName))
    return (await import('../query-commands/direct-navigation.js')).directNavigationCommandDescriptors;
  return (await import('./command-descriptors.js')).commandDescriptors;
}
