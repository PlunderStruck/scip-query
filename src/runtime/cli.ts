import { realpathSync } from 'node:fs';
import { enableCompileCache } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runCliWithErrorBoundary } from './cli-error-boundary.js';

if (isCliEntrypoint()) {
  // Compiling the bundled TypeScript costs more than most queries; Node keeps the result between runs.
  enableCompileCache?.();
  // A reader such as `head` may stop before the end.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });
  await runCliWithErrorBoundary(async () => {
    const { runCli } = await import('./cli-main.js');
    await runCli();
  });
}

function isCliEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  const thisFile = fileURLToPath(import.meta.url);
  try {
    return realpathSync(thisFile) === realpathSync(process.argv[1]);
  } catch {
    return thisFile === process.argv[1];
  }
}
