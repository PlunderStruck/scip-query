import { Help, program } from 'commander';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cliVersion, renderHeuristicNotice } from './cli-support.js';
import { loadInvocationCommandDescriptors } from './commands/invocation-command-descriptors.js';
import { registerCommandDescriptors } from './commands/command-registry.js';
import { renderRootCommandHelp } from './commands/command-panels.js';
import { activateCliProjectContext, resolveCliProjectContext } from './cli-context.js';
import { bringIndexUpToDate } from './index-refresh.js';
import { maybePrintUpdateNotice } from './update-notice.js';
import { installTerminalConsoleSanitizer, sanitizeTerminalText } from '../platform/terminal-output.js';
import { enterProjectListingCache } from '../platform/project-listing.js';
import { parseOutputPageSize } from './output-pagination.js';
import { runCliWithErrorBoundary } from './cli-error-boundary.js';

const cliEntrypoint = isCliEntrypoint();

/** Commands that manage the project's setup rather than answer questions about its code. */
const COMMANDS_WITHOUT_INDEX: ReadonlySet<string> = new Set([
  'config-validate',
  'continue',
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

if (cliEntrypoint) {
  installTerminalConsoleSanitizer();
  program.configureOutput({
    writeOut: (value) => process.stdout.write(sanitizeTerminalText(value)),
    writeErr: (value) => process.stderr.write(sanitizeTerminalText(value)),
  });
}

program
  .name('scip-query')
  .description('Language-agnostic code intelligence CLI powered by SCIP indexes')
  .version(cliVersion)
  .option(
    '--output-page-size <characters>',
    'Return bounded output pages with an exact continuation command',
    parseOutputPageSize,
  )
  .option('--output-cursor <cursor>', 'Continue a bounded output page')
  .option('--agent-output', 'Emit a bounded JSON projection for model-facing clients (requires --json)')
  .option('--json-output <path>', 'Atomically write the complete JSON result and print a small receipt')
  .option('--raw-json', 'Explicitly retain the legacy unpaged JSON stream (requires --json)')
  .option('--no-session', 'Disable the explicit exploration evidence ledger')
  .option('--reemit', 'Recovery only: render source and graph evidence again instead of citing session receipts')
  .option('--help-all', 'Display every command, including compatibility and deprecated controls');

const commandDescriptors = await loadInvocationCommandDescriptors(cliEntrypoint ? process.argv[2] : undefined);
registerCommandDescriptors(program, commandDescriptors);
let leaveListingCache: (() => void) | undefined;
const defaultHelp = new Help();
program.configureHelp({
  formatHelp: (command, helper) =>
    command === program ? renderRootCommandHelp(program, commandDescriptors) : defaultHelp.formatHelp(command, helper),
});
program.hook('preAction', async (_thisCommand, actionCommand) => {
  const commandName = actionCommand.name();
  if (commandName === 'continue') return;
  await maybePrintUpdateNotice({ commandName });
  if (COMMANDS_WITHOUT_INDEX.has(commandName)) return;
  leaveListingCache = enterProjectListingCache();
  const context = resolveCliProjectContext();
  activateCliProjectContext(context);
  if (!context.fixedIndex) await bringIndexUpToDate(context, commandName);
});
program.hook('postAction', endCommand);

function endCommand(): void {
  activateCliProjectContext(undefined);
  leaveListingCache?.();
  leaveListingCache = undefined;
}

export { program, renderHeuristicNotice };

export async function runCli(): Promise<void> {
  try {
    if (process.argv.includes('--help-all')) {
      process.stdout.write(renderRootCommandHelp(program, commandDescriptors, { includeCompatibility: true }));
    } else {
      await program.parseAsync();
    }
  } finally {
    endCommand();
  }
}

if (cliEntrypoint) await runCliWithErrorBoundary(runCli);

function isCliEntrypoint(): boolean {
  if (!process.argv[1]) {
    return false;
  }

  const thisFile = fileURLToPath(import.meta.url);
  try {
    return realpathSync(thisFile) === realpathSync(process.argv[1]);
  } catch {
    return thisFile === process.argv[1];
  }
}
