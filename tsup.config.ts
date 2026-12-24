import { defineConfig } from 'tsup';
import { rmSync } from 'node:fs';
import { PUBLIC_QUERY_ENTRIES, PUBLIC_QUERY_SOURCE_PATHS } from './src/queries/public-query-entries.js';

const queryEntries = Object.fromEntries(
  PUBLIC_QUERY_ENTRIES.map((entry) => [`queries/${entry}`, PUBLIC_QUERY_SOURCE_PATHS[entry]]),
);

// Minify JS to keep the published tarball compact. Sourcemaps are generated
// for local debugging but excluded from the tarball via package.json `files`.
export default defineConfig(() => {
  // All configurations emit into dist concurrently. Clean before any starts,
  // so a slower configuration cannot delete another configuration's output.
  rmSync(new URL('./dist', import.meta.url), { recursive: true, force: true });
  return [
    {
      entry: {
        index: 'src/index.ts',
        reindex: 'src/reindex/index.ts',
        runtime: 'src/runtime/index.ts',
        ...queryEntries,
      },
      format: ['esm'],
      dts: true,
      sourcemap: true,
      clean: false,
      minify: true,
      target: 'node22',
    },
    {
      entry: { cli: 'src/runtime/cli.ts' },
      external: ['./cli-main.js'],
      format: ['esm'],
      sourcemap: true,
      minify: true,
      target: 'node22',
      banner: {
        js: '#!/usr/bin/env node',
      },
    },
    {
      entry: { 'cli-main': 'src/runtime/cli-main.ts' },
      format: ['esm'],
      sourcemap: true,
      minify: true,
      target: 'node22',
      banner: {
        js: '#!/usr/bin/env node',
      },
    },
    {
      entry: { postinstall: 'src/runtime/postinstall.ts' },
      format: ['esm'],
      sourcemap: true,
      minify: true,
      target: 'node22',
    },
  ];
});
