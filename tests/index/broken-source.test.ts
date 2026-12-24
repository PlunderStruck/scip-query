import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { refs } from '../../src/queries/navigation/refs.js';
import { damagedSources, deepSources } from '../support/mutations.js';
import { type Files, withProject } from '../support/project.js';

/** Whatever the other files look like, these two are read right. In a folder of their own no text cut from this one leads to them. */
const SOUND: Files = {
  'src/whole/sound.ts': 'export function sound(): number {\n  return 1;\n}\n',
  'src/whole/caller.ts': "import { sound } from './sound.js';\n\nexport const total = sound() + 1;\n",
};

async function survives(files: Files, bytes: Readonly<Record<string, Uint8Array>> = {}): Promise<void> {
  await withProject(
    { ...files, ...SOUND },
    (db) => {
      const indexed = new Set(
        db.all<{ path: string }>('SELECT relative_path AS path FROM documents').map(({ path }) => path),
      );
      for (const path of [...Object.keys(files), ...Object.keys(bytes)]) expect(indexed).toContain(path);
      const calls = refs(db, 'sound').filter(({ use }) => use === 'call');
      expect(calls.map(({ relativePath, line }) => `${relativePath}:${line}`)).toEqual(['src/whole/caller.ts:2']);
      expect(db.get('PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });
    },
    (project) => {
      for (const [path, content] of Object.entries(bytes)) writeFileSync(join(project.root, path), content);
    },
  );
}

test('damaged source is indexed as far as it makes sense, and spoils nothing around it', async () => {
  await fc.assert(fc.asyncProperty(damagedSources, (files) => survives(files)));
});

test('no depth of nesting and no length of a chain stops the index', async () => {
  await fc.assert(fc.asyncProperty(deepSources, (files) => survives(files)));
});

test('a file may hold any bytes', async () => {
  const content = fc.oneof(
    fc.uint8Array({ maxLength: 2_000, size: 'max' }),
    fc.string({ unit: 'binary', maxLength: 500 }).map((text) => new TextEncoder().encode(text)),
    fc.string({ unit: 'binary', maxLength: 500 }).map((text) => new Uint8Array(Buffer.from(text, 'utf16le'))),
  );
  await fc.assert(
    fc.asyncProperty(content, (bytes) => survives({}, { 'src/bytes.ts': bytes, 'src/bytes.jsx': bytes })),
  );
});
