import type { CommandDescriptor } from '../command-kit/command-descriptor-types.js';

/** The commands asked for most, which start sooner when the others are not loaded. */
const ASKED_MOST: ReadonlyMap<string, () => Promise<CommandDescriptor>> = new Map([
  ['code', async () => (await import('../query-commands/code.js')).codeCommandDescriptor],
  ['map', async () => (await import('../query-commands/map.js')).mapCommandDescriptor],
  ['refs', async () => (await import('../query-commands/refs.js')).refsCommandDescriptor],
  ['trace', async () => (await import('../query-commands/trace.js')).traceCommandDescriptor],
]);

export async function loadInvocationCommandDescriptors(
  commandName: string | undefined,
): Promise<readonly CommandDescriptor[]> {
  const load = commandName === undefined ? undefined : ASKED_MOST.get(commandName);
  if (load) return [await load()];
  return (await import('./command-descriptors.js')).commandDescriptors;
}
