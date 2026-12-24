import fc from 'fast-check';
import { expect, test } from 'vitest';
import { dead } from '../../src/queries/cleanup/dead.js';
import { architecture } from '../../src/queries/graph/architecture.js';
import { health } from '../../src/queries/health/health.js';
import { review } from '../../src/queries/health/review.js';
import { nearCopies } from '../../src/queries/health/similar.js';
import { programs } from '../support/program.js';
import { withProject } from '../support/project.js';

test('a scope keeps what is at a path or below it, and one that fits nothing is an error', async () => {
  await fc.assert(
    fc.asyncProperty(programs, fc.nat(), fc.nat(), async ({ files }, pick, depth) => {
      const paths = Object.keys(files);
      const steps = paths[pick % paths.length]!.split('/');
      const scope = steps.slice(0, 1 + (depth % steps.length)).join('/');
      const isBelow = (file: string): boolean => file === scope || file.startsWith(`${scope}/`);
      await withProject(files, (db, project) => {
        project.commitAll();
        const all = dead(db);
        const going = new Set([...all.files.map(({ file }) => file), ...all.declarations.map(({ symbol }) => symbol)]);
        for (const written of [scope, `./${scope}/`, `${project.root}/${scope}`]) {
          const found = dead(db, { scope: written });
          expect(found).toEqual(dead(db, { scope }));
          // What only unused code outside the scope needs stays, and with it an export that may be needless.
          expect(found.needlessExports.filter(({ file, symbol }) => !going.has(file) && !going.has(symbol))).toEqual(
            all.needlessExports.filter(({ file }) => isBelow(file)),
          );
          expect(found.needlessExports.filter(({ file }) => !isBelow(file))).toEqual([]);
        }
        expect(health(db, { scope }).findings.map(({ id }) => id)).toEqual(
          health(db)
            .findings.filter(({ sites }) => sites.some(({ file }) => isBelow(file)))
            .map(({ id }) => id),
        );
        for (const ask of [dead, health, nearCopies, architecture, review]) {
          expect(() => ask(db, { scope })).not.toThrow();
          expect(() => ask(db, { scope: `${scope}/nowhere` })).toThrow(/^No indexed file is at /);
        }
      });
    }),
  );
});
