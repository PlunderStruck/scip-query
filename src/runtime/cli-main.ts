import { Help, program } from 'commander';
import { cliVersion } from '../platform/package.js';
import { enterProjectListingCache } from '../platform/project-listing.js';
import { installTerminalConsoleSanitizer, sanitizeTerminalText } from '../platform/terminal-output.js';
import { JSON_FILE_OPTION } from './command-kit/command-spec-builders.js';
import { activateCliProjectContext, resolveCliProjectContext } from './project/cli-context.js';
import { loadInvocationCommandDescriptors } from './commands/invocation-command-descriptors.js';
import { renderRootCommandHelp } from './commands/command-panels.js';
import { registerCommandDescriptors } from './commands/command-registry.js';
import { bringIndexUpToDate } from './project/index-refresh.js';
import { announceUpdate } from './update-notice.js';

/** Commands that manage the project's setup rather than answer questions about its code. */
const COMMANDS_WITHOUT_INDEX: ReadonlySet<string> = new Set([
  'config-validate',
  'doctor',
  'init',
  'install-skills',
  'reindex',
  'setup',
  'setup-agent',
  'status',
  'suppress',
  'uninstall',
]);

export async function runCli(argv: readonly string[] = process.argv): Promise<void> {
  installTerminalConsoleSanitizer();
  const descriptors = await loadInvocationCommandDescriptors(argv[2]);
  program
    .name('scip-query')
    .description('Answers questions about how code fits together: who uses what, what a change reaches, what can go.')
    .version(cliVersion)
    .option(JSON_FILE_OPTION.flags, JSON_FILE_OPTION.description)
    .configureOutput({
      writeOut: (value) => process.stdout.write(sanitizeTerminalText(value)),
      writeErr: (value) => process.stderr.write(sanitizeTerminalText(value)),
    });
  const usualHelp = new Help();
  registerCommandDescriptors(program, descriptors);
  program.configureHelp({
    formatHelp: (command, helper) =>
      command === program ? renderRootCommandHelp(program, descriptors) : usualHelp.formatHelp(command, helper),
  });

  let leaveListingCache: (() => void) | undefined;
  program.hook('preAction', async (_program, command) => {
    announceUpdate();
    if (COMMANDS_WITHOUT_INDEX.has(command.name())) return;
    leaveListingCache = enterProjectListingCache();
    const context = resolveCliProjectContext();
    activateCliProjectContext(context);
    if (!context.fixedIndex) await bringIndexUpToDate(context, command.name());
  });
  try {
    await program.parseAsync(argv);
  } finally {
    activateCliProjectContext(undefined);
    leaveListingCache?.();
  }
}
