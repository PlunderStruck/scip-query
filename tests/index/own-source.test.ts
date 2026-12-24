import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { compile } from '../support/compiler.js';
import { compareKeys } from '../support/keys.js';
import { compareOverrides } from '../support/overrides.js';
import { withProject } from '../support/project.js';
import { compareResolution } from '../support/resolution.js';

test('the engine and the TypeScript compiler agree on every name in this repository', async () => {
  const root = join(import.meta.dirname, '../..');
  const paths = ts.sys
    .readDirectory(join(root, 'src'), ['.ts'])
    .map((path) => relative(root, path).replaceAll('\\', '/'));
  const files = Object.fromEntries(paths.map((path) => [path, readFileSync(join(root, path), 'utf8')]));
  await withProject(files, (db) => {
    const program = compile(files);
    const { compared, disagreements } = compareResolution(db, program);
    expect(compared).toBeGreaterThan(20_000);
    expect(disagreements).toEqual([]);
    expect(compareKeys(db, program)).toMatchObject({ missed: [], wrong: [] });
    expect(compareOverrides(db, program)).toMatchObject({ missed: [], invented: [] });
  });
});
