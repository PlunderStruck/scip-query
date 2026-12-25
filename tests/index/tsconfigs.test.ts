import { realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import fc from 'fast-check';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { fileMap } from '../../src/queries/map/file-map.js';
import { withProject } from '../support/project.js';
import { referring, USERS } from '../support/tsconfigs.js';

/** The service that answers editors. */
function editorService(): ts.server.ProjectService {
  const nothing = (): void => undefined;
  const watcher = { close: nothing };
  const host: ts.server.ServerHost = {
    ...ts.sys,
    watchFile: () => watcher,
    watchDirectory: () => watcher,
    setTimeout: nothing,
    clearTimeout: nothing,
    setImmediate: nothing,
    clearImmediate: nothing,
  };
  const logger: ts.server.Logger = {
    close: nothing,
    hasLevel: () => false,
    loggingEnabled: () => false,
    perftrc: nothing,
    info: nothing,
    startGroup: nothing,
    endGroup: nothing,
    msg: nothing,
    getLogFileName: () => undefined,
  };
  return new ts.server.ProjectService({
    host,
    logger,
    cancellationToken: ts.server.nullCancellationToken,
    useSingleInferredProject: false,
    useInferredProjectPerProjectRoot: false,
    session: undefined,
  });
}

test('each file goes by the tsconfig that an editor picks for it, also when others only refer to that one', async () => {
  let compared = 0;
  await fc.assert(
    fc.asyncProperty(referring, ({ files, circle }) =>
      withProject(files, (db, { root }) => {
        // It is enough that there is an answer.
        if (circle) return;
        const real = realpathSync.native(root).replaceAll('\\', '/');
        const service = editorService();
        for (const user of USERS) {
          const path = ts.server.toNormalizedPath(join(real, user).replaceAll('\\', '/'));
          service.openClientFile(path);
          const project = service.getDefaultProjectForFile(path, false);
          if (!project || project.projectKind !== ts.server.ProjectKind.Configured) continue;
          const { resolvedModule } = ts.resolveModuleName('@/target', path, project.getCompilationSettings(), ts.sys);
          const leads = resolvedModule && relative(real, resolvedModule.resolvedFileName).replaceAll('\\', '/');
          compared += 1;
          expect({ user, leads: fileMap(db, user).imports.map(({ file }) => file) }).toEqual({ user, leads: [leads] });
        }
      }),
    ),
  );
  expect(compared).toBeGreaterThan(0);
});
