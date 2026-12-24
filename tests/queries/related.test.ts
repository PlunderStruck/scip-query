import fc from 'fast-check';
import { expect, test } from 'vitest';
import { repositoryContext } from '../../src/queries/impact/context.js';
import { refs, relatedMembers } from '../../src/queries/navigation/refs.js';
import { complaints } from '../support/compiler.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

/** Interfaces and classes that extend and implement each other and declare some members anew. */
interface Type {
  name: string;
  file: string;
  isClass: boolean;
  /** At most one class, which a class extends. The rest are interfaces. */
  parents: readonly Type[];
  /** How it writes each member. */
  members: ReadonlyMap<string, 'property' | 'method' | 'accessor'>;
  /** Lines that use each member on a value of this type. */
  uses: number;
  /** A type that its header names between angle brackets only, so that nothing is inherited from it. */
  decoy: Type | undefined;
}

const MEMBERS = ['flags', 'run', 'size'];

const families = fc
  .array(
    fc.record({
      file: fc.constantFrom('src/a.ts', 'src/b.ts', 'src/deep/c.ts'),
      isClass: fc.boolean(),
      parents: fc.array(fc.nat(9), { maxLength: 3 }),
      members: fc.array(fc.constantFrom('property', 'method', 'accessor', null), { minLength: 3, maxLength: 3 }),
      uses: fc.nat(2),
      decoy: fc.option(fc.nat(9), { nil: undefined }),
    }),
    { minLength: 2, maxLength: 9 },
  )
  .map((plans) => {
    const types: Type[] = [];
    for (const { file, isClass, parents, members, uses, decoy } of plans) {
      const earlier = [...new Set(parents.map((at) => types[at % types.length]).filter((one) => one !== undefined))];
      const base = isClass ? earlier.find((one) => one.isClass) : undefined;
      types.push({
        name: `Type${types.length}`,
        file,
        isClass,
        parents: [...(base ? [base] : []), ...earlier.filter((one) => !one.isClass)],
        members: new Map(MEMBERS.flatMap((name, at) => (members[at] ? [[name, members[at]] as const] : []))),
        uses,
        decoy: decoy === undefined ? undefined : types[decoy % types.length],
      });
    }
    return types;
  });

function textOf({ name, isClass, parents, members, decoy }: Type): string {
  const names = (wanted: boolean): string =>
    parents
      .filter((one) => one.isClass === wanted)
      .map((one) => (decoy ? `${one.name}<${decoy.name}, () => { of: ${decoy.name} }>` : one.name))
      .join(', ');
  const own = `<Of${decoy ? ` extends ${decoy.name} | object` : ''} = object,\n  Out = () => { of: Of }>`;
  const base = names(true);
  const rest = names(false);
  const heads = [base && `extends ${base}`, rest && `${isClass ? 'implements' : 'extends'} ${rest}`].filter(Boolean);
  const lines = [...members].map(([member, form]) => {
    if (form === 'property') return isClass ? `${member} = () => 1;` : `${member}: () => number;`;
    if (form === 'method') return isClass ? `${member}() { return 1; }` : `${member}(): number;`;
    return `get ${member}(): () => number${isClass ? ' { return () => 1; }' : ';'}`;
  });
  return `export ${isClass ? 'class' : 'interface'} ${name}${own} ${heads.join(' ')} {\n${lines.map((line) => `  ${line}\n`).join('')}}\n`;
}

function filesOf(types: readonly Type[]): Record<string, string> {
  const places = [...new Set(types.map(({ file }) => file))];
  const importing = (needed: readonly Type[], from: string): string =>
    [...new Set(needed)]
      .filter(({ file }) => file !== from)
      .map(
        ({ name, file }) => `import { ${name} } from '${from.includes('/deep/') ? '..' : '.'}/${file.slice(4, -3)}';\n`,
      )
      .join('');
  const texts = places.map((place) => {
    const own = types.filter(({ file }) => file === place);
    const needed = own.flatMap(({ parents, decoy }) => [...parents, ...(decoy ? [decoy] : [])]);
    return [place, importing(needed, place) + own.map(textOf).join('\n')];
  });
  const using = types.flatMap(({ name, members, uses }) =>
    uses === 0
      ? []
      : [
          `export function with${name}(one: ${name}) {`,
          ...[...members.keys()].flatMap((member) => Array.from({ length: uses }, () => `  one.${member}();`)),
          '}\n',
        ],
  );
  const uses = importing(
    types.filter(({ uses }) => uses > 0),
    'src/uses.ts',
  );
  return { ...Object.fromEntries(texts), 'src/uses.ts': `${uses}${using.join('\n')}\nexport {};\n` };
}

const above = (type: Type): Set<Type> => {
  const found = new Set(type.parents);
  for (const one of found) for (const parent of one.parents) found.add(parent);
  return found;
};

test('refs and context name every other type that declares the member, and nothing used is called unused', async () => {
  await fc.assert(
    fc.asyncProperty(families, async (types) => {
      const files = filesOf(types);
      await withProject(files, (db) => {
        for (const type of types) {
          for (const member of type.members.keys()) {
            const asked = `${type.name}.${member}`;
            const others = (chosen: (other: Type) => boolean, place: string): string[] =>
              types
                .filter((other) => other !== type && other.members.has(member) && chosen(other))
                .map((other) => `${place} ${other.name} ${other.file} ${other.uses}`);
            const found = relatedMembers(db, asked).map(
              ({ shortName, file, place, uses }) => `${place} ${shortName.split('.')[0]} ${file} ${uses}`,
            );
            expect(found.sort()).toEqual(
              [
                ...others((other) => above(type).has(other), 'above'),
                ...others((other) => above(other).has(type), 'below'),
              ].sort(),
            );
          }
          const context = repositoryContext(db, type.name)!;
          if (context.kind !== 'symbol') throw new Error(`${type.name} is a ${context.kind}`);
          const used = refs(db, type.name).filter(({ use }) => use && use !== 'import' && use !== 'export');
          expect(new Set(context.callers.map(({ file }) => file))).toEqual(
            new Set(used.map(({ relativePath }) => relativePath)),
          );
          expect(context.callers.length > 0).toBe(
            type.uses > 0 || types.some(({ parents, decoy }) => decoy === type || parents.includes(type)),
          );
        }
      });
      // What the generator writes is what it says, except for a class with another form of a member than its base.
      expect(complaints(files).filter((one) => !/accessor|property|incorrectly/.test(one))).toEqual([]);
    }),
    { numRuns: RUNS },
  );
});
