import fc from 'fast-check';
import { expect, test } from 'vitest';
import { trace } from '../../src/queries/navigation/trace.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { handedUnder } from '../../src/symbols/place-lookup.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';
import { manifest, pathTo, routesOf, running, SERVERS } from '../support/servers.js';

const byFile = Object.values(SERVERS).filter(({ isWritten }) => !isWritten);

/** The functions that the answers to a request call. */
const found = (db: ScipDatabase, text: string): string[] =>
  handedUnder(db, text)
    .flatMap(({ place }) => trace(db, `${place.file}:${place.startLine + 1}`)!.callees)
    .map(({ name }) => name.replace('()', ''))
    .filter((name) => name.startsWith('work'))
    .sort();

const program = fc
  .constantFrom(...byFile)
  .chain((server) => fc.record({ server: fc.constant(server), routes: routesOf(server) }));

test('a request finds the file that a framework takes for it', async () => {
  await fc.assert(
    fc.asyncProperty(program, fc.nat(5), async ({ server, routes }, more) => {
      const files = { 'package.json': manifest(server), ...server.files(routes) };
      await withProject(files, (db) => {
        for (const route of routes)
          for (const path of [pathTo(route, () => '7', more), pathTo(route, () => 'list', more + 1)])
            for (const method of [undefined, 'get', 'post'] as const) {
              const text = `${method ? `${method.toUpperCase()} ` : ''}https://pay.dev${path}?all=yes`;
              expect({ text, runs: found(db, text) }).toEqual({ text, runs: running(server, routes, path, method) });
            }
      });
    }),
    { numRuns: RUNS },
  );
});
