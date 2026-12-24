import fc from 'fast-check';
import { expect, test } from 'vitest';
import { cleanupPlan } from '../../src/queries/cleanup/cleanup-plan.js';
import { dead } from '../../src/queries/cleanup/dead.js';
import { affected } from '../../src/queries/graph/affected.js';
import { architecture } from '../../src/queries/graph/architecture.js';
import { cycles } from '../../src/queries/graph/cycles.js';
import { health } from '../../src/queries/health/health.js';
import { review } from '../../src/queries/health/review.js';
import { nearCopies } from '../../src/queries/health/similar.js';
import { programs } from '../support/program.js';
import { withProject } from '../support/project.js';

test('a scope keeps what is at a path or below it, and one that fits nothing is an error', async () => {
  await fc.assert(
    fc.asyncProperty(programs, fc.nat(), fc.nat(), async ({ files, units }, pick, depth) => {
      const paths = Object.keys(files);
      const steps = paths[pick % paths.length]!.split('/');
      const scope = steps.slice(0, 1 + (depth % steps.length)).join('/');
      const isBelow = (file: string): boolean => file === scope || file.startsWith(`${scope}/`);
      await withProject(files, (db, project) => {
        project.commitAll();
        const all = dead(db);
        for (const written of [scope, `./${scope}/`, `${project.root}/${scope}`]) {
          const { files: unused, declarations, needlessExports } = dead(db, { scope: written });
          expect(unused).toEqual(all.files.filter(({ file }) => isBelow(file)));
          expect(declarations).toEqual(all.declarations.filter(({ file }) => isBelow(file)));
          expect(needlessExports).toEqual(all.needlessExports.filter(({ file }) => isBelow(file)));
        }
        expect(cycles(db, { scope })).toEqual(cycles(db).filter((cycle) => cycle.files.some(isBelow)));
        expect(health(db, { scope }).findings.map(({ id }) => id)).toEqual(
          health(db)
            .findings.filter(({ sites }) => sites.some(({ file }) => isBelow(file)))
            .map(({ id }) => id),
        );
        const { name } = units[pick % units.length]!;
        expect(affected(db, name, { scope }).rows).toEqual(affected(db, name).rows.filter(({ file }) => isBelow(file)));
        for (const ask of [dead, cycles, health, nearCopies, architecture, review, cleanupPlan]) {
          expect(() => ask(db, { scope })).not.toThrow();
          expect(() => ask(db, { scope: `${scope}/nowhere` })).toThrow(/^No indexed file is at /);
        }
      });
    }),
  );
});
