import fc from 'fast-check';
import { expect, test } from 'vitest';
import { code } from '../../src/queries/navigation/code.js';
import { outline, type OutlineNode } from '../../src/queries/navigation/outline.js';
import { functionsIn } from '../../src/storage/function-rows.js';
import { checkPrograms, checkProgramsWith } from '../support/check-programs.js';
import { isInClass } from '../support/program.js';
import { withProject } from '../support/project.js';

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

/** Functions inside each other, with every way to write one, each of which starts on a line of its own. */
interface Nested {
  form: keyof typeof FORMS;
  name: string;
  inside: Nested[];
}

const FORMS = {
  declared: (name: string) => [`function ${name}(value: number) {`, '}'],
  constant: (name: string) => [`const ${name} = (value: number) => {`, '};'],
  wrapped: (name: string) => [`const ${name} = memo((value: number) => {`, '});'],
  callback: () => ['numbers.forEach((value) => {', '});'],
  handed: (name: string) => [`router.get('/${name}', (value: number) => {`, '});'],
  method: (name: string) => [`class ${name}Box { ${name}(value: number) {`, '} }'],
  property: (name: string) => [`const ${name}Table = { ${name}: (value: number) => {`, '} };'],
  given: (name: string) => [`router.use({ ${name}(value: number) {`, '} });'],
  atOnce: () => [';((value: number) => {', '})(1);'],
} as const;

const { nested } = fc.letrec<{ nested: Nested[]; one: Nested }>((tie) => ({
  nested: fc.oneof({ maxDepth: 4 }, fc.constant<Nested[]>([]), fc.array(tie('one'), { maxLength: 4 })),
  one: fc.record({
    form: fc.constantFrom(...(Object.keys(FORMS) as (keyof typeof FORMS)[])),
    name: fc.constantFrom('load', 'save', 'run', 'map'),
    inside: tie('nested'),
  }),
}));

function linesOf(functions: readonly Nested[], depth = 0): string[] {
  const taken = new Set<string>();
  return functions.flatMap(({ form, name, inside }) => {
    const own = taken.has(name) ? `${name}${taken.size}` : name;
    taken.add(own);
    const [start, end] = FORMS[form](own);
    const indent = '  '.repeat(depth);
    return [`${indent}${start}`, `${indent}  total += value;`, ...linesOf(inside, depth + 1), `${indent}${end}`];
  });
}

const HEAD = `declare const numbers: number[];
declare const router: { get(path: string, run: (value: number) => void): void; use(one: object): void };
declare const memo: <T>(run: T) => T;
let total = 0;
`;

test('every function is found by the line and the name that reports give it', async () => {
  const files = fc.dictionary(fc.constantFrom('src/one.ts', 'src/two.ts', 'src/load.ts'), nested, { minKeys: 1 });
  await fc.assert(
    fc.asyncProperty(files, async (programs) => {
      const written = Object.entries(programs).map(([file, functions]) => [file, HEAD + linesOf(functions).join('\n')]);
      await withProject(Object.fromEntries(written) as Record<string, string>, (db) => {
        const rows = functionsIn(db, Object.keys(programs));
        for (const { file, name, startLine, endLine } of rows) {
          const [atLine] = code(db, [`${file}:${startLine + 1}`]).sources;
          expect([atLine?.file, atLine?.startLine, atLine?.endLine]).toEqual([file, startLine, endLine]);
          const [called] = code(db, [`${file}/${name}`]).sources;
          const alike = rows.filter((one) => one.file === file && one.name === name).map((one) => one.startLine);
          expect({ name, file: called?.file, isIt: alike.includes(called?.startLine ?? -1) }).toEqual({
            ...{ name, file },
            isIt: true,
          });
        }
      });
    }),
  );
});
