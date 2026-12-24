import { expect, test } from 'vitest';
import { codeBatch } from '../../src/queries/navigation/code.js';
import { outline, type OutlineNode } from '../../src/queries/navigation/outline.js';
import { checkPrograms } from '../support/check-programs.js';
import { isInClass } from '../support/program.js';

test('code gives the exact text of a declaration', async () => {
  await checkPrograms(({ db, units, files }) => {
    for (const unit of units) {
      const { selector, file, startLine, endLine } = unit;
      const lines = files[file]!.split('\n');
      const [from, to] = isInClass(unit) ? [startLine + 1, endLine - 1] : [startLine, endLine];
      const [found] = codeBatch(db, [selector]).entries[0]!.results;
      expect([found?.relativePath, found?.startLine, found?.endLine]).toEqual([file, from, to]);
      expect(found?.source).toBe(lines.slice(from, to + 1).join('\n'));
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
          const unit = unitOf(node.symbol);
          const inClass = parent?.symbol.endsWith('#');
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
