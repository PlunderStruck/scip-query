import { join } from 'node:path';
import { build } from 'tsup';

const ROOT = join(import.meta.dirname, '../..');
/** Beside `dist`, so that the engine and `package.json` are found the same way, and out of the way of a release. */
export const TEST_BUILD = join(ROOT, 'dist-test');

/** Bundle the command line from the current source, for the tests that run it as a process. */
export default async function setup(): Promise<void> {
  await build({
    config: false,
    silent: true,
    entry: Object.fromEntries(
      ['cli', 'cli-main', 'update-check'].map((name) => [name, join(ROOT, `src/runtime/${name}.ts`)]),
    ),
    external: ['./cli-main.js'],
    outDir: TEST_BUILD,
    format: ['esm'],
    target: 'node22',
    tsconfig: join(ROOT, 'tsconfig.json'),
  });
}
