import fc from 'fast-check';
import { expect, test } from 'vitest';
import { code } from '../../src/queries/navigation/code.js';
import { outline, type OutlineNode } from '../../src/queries/navigation/outline.js';
import { checkPrograms, checkProgramsWith } from '../support/check-programs.js';
import { isInClass } from '../support/program.js';

const COMMENTS: Readonly<Record<string, readonly string[]>> = {
  none: [],
  lines: ['// Says what it does,', '// in two lines.'],
  block: ['/** Says what it does. */'],
  'long block': ['/**', ' * Says what it does,', ' * in two lines.', ' */'],
};

test('code gives the exact text of a declaration with the comment right above it, by any of its names', async () => {
  await checkProgramsWith(fc.constantFrom(...Object.keys(COMMENTS)), async ({ project, units, files }, kind) => {
    const comment = COMMENTS[kind]!;
    const commented = new Map(Object.entries(files).map(([file, text]) => [file, text.split('\n')]));
    // From the bottom up, so that the lines above stay where they are.
    for (const unit of [...units].reverse())
      commented.get(unit.file)!.splice(isInClass(unit) ? unit.nameLine : unit.startLine, 0, ...comment);
    project.write(Object.fromEntries([...commented].map(([file, lines]) => [file, lines.join('\n')])));
    await project.index();
    const db = project.open();
    try {
      const before = new Map<string, number>();
      for (const unit of units) {
        const { file, name, startLine, endLine } = unit;
        const above = before.get(file) ?? 0;
        before.set(file, above + comment.length);
        const [from, to] = isInClass(unit) ? [startLine + 1, endLine - 1] : [startLine, endLine];
        const [first, last] = [from + above, to + above + comment.length];
        const inFile = `${file}/${isInClass(unit) ? `${name[0]!.toUpperCase()}${name.slice(1)}Box.${name}` : name}`;
        const { sources, missing } = code(db, [
          `${file}:${first + comment.length + 1}`,
          inFile,
          `${file}:${first + 1}-${last + 1}`,
        ]);
        expect(missing).toEqual([]);
        expect(sources).toHaveLength(3);
        for (const found of sources) {
          expect([found.file, found.startLine, found.endLine]).toEqual([file, first, last]);
          expect(found.source).toBe(
            commented
              .get(file)!
              .slice(first, last + 1)
              .join('\n'),
          );
        }
      }
    } finally {
      db.close();
    }
  });
});

test('outline lists every declaration once, methods below their class', async () => {
  await checkPrograms(({ db, units, files, unitOf }) => {
    for (const file of Object.keys(files)) {
      const tops: string[] = [];
      const inside: string[] = [];
      const visit = (nodes: readonly OutlineNode[], parent?: OutlineNode): void => {
        for (const node of nodes) {
          const unit = unitOf(node.symbol!);
          const inClass = parent?.symbol?.endsWith('#');
          if (unit) (inClass ? inside : tops).push(`${unit.selector} ${node.startLine}-${node.endLine}`);
          if (unit && inClass) expect(parent!.startLine).toBe(unit.startLine);
          visit(node.children, node);
        }
      };
      visit(outline(db, file));
      const own = units.filter((unit) => unit.file === file);
      const [members, others] = [own.filter(isInClass), own.filter((unit) => !isInClass(unit))];
      expect(tops).toEqual(others.map(({ selector, startLine, endLine }) => `${selector} ${startLine}-${endLine}`));
      expect(inside).toEqual(
        members.map(({ selector, startLine, endLine }) => `${selector} ${startLine + 1}-${endLine - 1}`),
      );
    }
  });
});
