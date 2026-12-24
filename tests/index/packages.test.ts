import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import fc from 'fast-check';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { deps } from '../../src/queries/navigation/deps.js';
import { refs } from '../../src/queries/navigation/refs.js';
import { installedPackages } from '../support/packages.js';
import { type TestProject, withProject } from '../support/project.js';
import { compareResolution, engineReasons } from '../support/resolution.js';
import { workspaces } from '../support/workspace.js';

const linking =
  (links: Readonly<Record<string, string>>) =>
  ({ root }: TestProject): void => {
    for (const [from, to] of Object.entries(links)) {
      mkdirSync(dirname(join(root, from)), { recursive: true });
      symlinkSync(join(root, to), join(root, from), 'junction');
    }
  };

const parsed = new Map<string, ts.SourceFile | undefined>();

/** The compiler's view of a project on disk. */
function onDisk(root: string): ts.Program {
  const { config } = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  const { options, fileNames } = ts.parseJsonConfigFileContent(config, ts.sys, root);
  const host = ts.createCompilerHost(options, true);
  const read = host.getSourceFile.bind(host);
  host.getCurrentDirectory = () => root;
  host.getSourceFile = (path, ...rest) => {
    if (!path.includes('/typescript/lib/')) return read(path, ...rest);
    if (!parsed.has(path)) parsed.set(path, read(path, ...rest));
    return parsed.get(path);
  };
  return ts.createProgram(fileNames, options, host);
}

const NOT_FOUND = [2307, 7016];

/** Whether the compiler has nothing against a file but modules that are not there, which must stay unknown. */
const compiles = (program: ts.Program, file: ts.SourceFile): boolean =>
  program.getSemanticDiagnostics(file).every(({ code }) => NOT_FOUND.includes(code));

test('imports of installed packages lead where the TypeScript compiler finds them', async () => {
  let names = 0;
  await fc.assert(
    fc.asyncProperty(installedPackages, ({ files, links }) =>
      withProject(
        files,
        async (db, { root }) => {
          // As the compiler writes it. The other one keeps short names such as RUNNER~1.
          const real = realpathSync.native(root);
          const program = onDisk(real);
          const pathIn = (file: ts.SourceFile): string => relative(real, file.fileName).replaceAll('\\', '/');
          const right = new Set(
            program
              .getSourceFiles()
              .filter((file) => compiles(program, file))
              .map(pathIn),
          );
          const { compared, disagreements } = compareResolution(db, program, pathIn, (path) => right.has(path));
          names += compared;
          expect(disagreements, disagreements.length ? await engineReasons(db, disagreements) : '').toEqual([]);
        },
        linking(links),
      ),
    ),
  );
  expect(names).toBeGreaterThan(0);
});

test('packages of the project lead to their sources, built or not, installed or not', async () => {
  await fc.assert(
    fc.asyncProperty(workspaces, ({ files, links, user, used }) =>
      withProject(
        files,
        (db) => {
          expect(deps(db, user).map(({ relativePath }) => relativePath)).toEqual(Object.keys(used).sort());
          for (const name of Object.values(used))
            expect(refs(db, name).map(({ relativePath }) => relativePath)).toContain(user);
        },
        (project) => {
          project.git('init', '-q');
          linking(links)(project);
        },
      ),
    ),
  );
});
