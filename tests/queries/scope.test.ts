import fc from 'fast-check';
import { expect, test } from 'vitest';
import { dead } from '../../src/queries/cleanup/dead.js';
import { health } from '../../src/queries/health/health.js';
import { review } from '../../src/queries/health/review.js';
import { nearCopies } from '../../src/queries/health/similar.js';
import { programs } from '../support/program.js';
import { withProject } from '../support/project.js';

const picks = fc.array(fc.tuple(fc.nat(), fc.nat()), { minLength: 1, maxLength: 3 });

test('a report about places keeps what is at one of them or below it, and a place that fits nothing is an error', async () => {
  await fc.assert(
    fc.asyncProperty(programs, picks, async ({ files }, chosen) => {
      const every = Object.keys(files);
      const paths = chosen.map(([pick, depth]) => {
        const steps = every[pick % every.length]!.split('/');
        return steps.slice(0, 1 + (depth % steps.length)).join('/');
      });
      const isBelow = (file: string): boolean => paths.some((path) => file === path || file.startsWith(`${path}/`));
      await withProject(files, (db, project) => {
        project.commitAll();
        const all = dead(db);
        const going = new Set([...all.files.map(({ file }) => file), ...all.declarations.map(({ symbol }) => symbol)]);
        for (const written of [
          paths,
          paths.map((path) => `./${path}/`),
          [...paths, ...paths].map((path) => `${project.root}/${path}`).reverse(),
        ]) {
          const found = dead(db, { paths: written });
          expect(found).toEqual(dead(db, { paths }));
          // What only unused code somewhere else needs stays, and with it an export that may be needless.
          expect(found.needlessExports.filter(({ file, symbol }) => !going.has(file) && !going.has(symbol))).toEqual(
            all.needlessExports.filter(({ file }) => isBelow(file)),
          );
          expect(found.needlessExports.filter(({ file }) => !isBelow(file))).toEqual([]);
        }
        expect(health(db, { paths }).findings.map(({ id }) => id)).toEqual(
          health(db)
            .findings.filter(({ sites }) => sites.some(({ file }) => isBelow(file)))
            .map(({ id }) => id),
        );
        for (const ask of [dead, health, nearCopies, review]) {
          expect(() => ask(db, { paths })).not.toThrow();
          expect(() => ask(db, { paths: [...paths, `${paths[0]}/nowhere`] })).toThrow(/^No indexed file is at /);
        }
      });
    }),
  );
});
