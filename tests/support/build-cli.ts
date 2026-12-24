import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'tsup';

const ROOT = join(import.meta.dirname, '../..');
/** Beside `dist`, so that the engine and `package.json` are found the same way, and out of the way of a release. */
export const TEST_BUILD = join(ROOT, 'dist-test');

/** Bundle the command line from the current source, for the tests that run it as a process. */
export default async function setup(): Promise<void> {
  mkdirSync(TEST_BUILD, { recursive: true });
  const built = mkdtempSync(join(TEST_BUILD, 'build-'));
  await build({
    config: false,
    silent: true,
    entry: Object.fromEntries(
      ['cli', 'cli-main', 'update-check'].map((name) => [name, join(ROOT, `src/runtime/${name}.ts`)]),
    ),
    external: ['./cli-main.js'],
    outDir: built,
    format: ['esm'],
    target: 'node22',
    tsconfig: join(ROOT, 'tsconfig.json'),
  });
  // Other test runs may be starting the command line right now, so they get whole files, and the entries last.
  const files = readdirSync(built).sort((a, b) => Number(b.startsWith('chunk-')) - Number(a.startsWith('chunk-')));
  for (const file of files) renameSync(join(built, file), join(TEST_BUILD, file));
  rmSync(built, { recursive: true });
}
