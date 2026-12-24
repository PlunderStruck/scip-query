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
  /** How its header names the interfaces above it. */
  link: Link;
  /** Written inside a function, where nothing else can name it. */
  isHidden: boolean;
}

/** `Partial<Type0>`, `type Named1 = Type0`, or a class that a function makes: `class Type1 extends made<Type0>()`. */
type Link = 'plain' | 'partial' | 'alias' | 'made';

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
      link: fc.constantFrom<Link>('plain', 'plain', 'partial', 'alias', 'made'),
      isHidden: fc.nat(5).map((one) => one === 0),
    }),
    { minLength: 2, maxLength: 9 },
  )
  .map((plans) => {
    const types: Type[] = [];
    for (const [at, plan] of plans.entries()) {
      const { file, isClass, uses, link } = plan;
      const known = types.filter(({ isHidden }) => !isHidden);
      const earlier = [...new Set(plan.parents.map((one) => known[one % known.length]).filter(isGiven))];
      const base = isClass ? earlier.find((one) => one.isClass) : undefined;
      const interfaces = earlier.filter((one) => !one.isClass);
      const isMade = link === 'made' && isClass && !base && interfaces.length === 1;
      const members = new Map(
        MEMBERS.flatMap((name, i) => (plan.members[i] ? [[name, plan.members[i]] as const] : [])),
      );
      if (isClass && !isMade && link !== 'partial')
        for (const promised of interfaces.flatMap((one) => [...membersOf(one)]))
          if (!members.has(promised) && !(base && membersOf(base).has(promised))) members.set(promised, 'property');
      const isHidden = plan.isHidden && isClass;
      types.push({
        name: `Type${at}`,
        file,
        isClass,
        parents: [...(base ? [base] : []), ...interfaces],
        members,
        uses: isHidden ? 0 : uses,
        decoy: plan.decoy === undefined ? undefined : known[plan.decoy % known.length],
        link: link === 'made' && !isMade ? 'plain' : link,
        isHidden,
      });
    }
    return types;
  });

const isGiven = <T>(one: T | undefined): one is T => one !== undefined;

/** The names a value of a type has for certain. */
const membersOf = ({ isClass, members, parents, link }: Type): Set<string> =>
  new Set([
    ...members.keys(),
    ...parents
      .filter((one) => (isClass ? one.isClass || link === 'made' : link !== 'partial'))
      .flatMap((one) => [...membersOf(one)]),
  ]);

function textOf(type: Type): string {
  const { name, isClass, parents, members, decoy, link, isHidden } = type;
  const filled = (one: Type): string => (decoy ? `${one.name}<${decoy.name}, () => { of: ${decoy.name} }>` : one.name);
  const interfaces = parents.filter((one) => !one.isClass);
  const linked = interfaces.map((one, at) => {
    if (link === 'partial') return `Partial<${filled(one)}>`;
    return link === 'alias' ? `Named${name}${at}` : filled(one);
  });
  const aliases = link === 'alias' ? interfaces.map((one, at) => `type Named${name}${at} = ${filled(one)};\n`) : [];
  const base = link === 'made' ? `made<${linked.join('')}>()` : parents.filter((one) => one.isClass).map(filled)[0];
  const rest = link === 'made' ? '' : linked.join(', ');
  const own = `<Of${decoy ? ` extends ${decoy.name} | object` : ''} = object,\n  Out = () => { of: Of }>`;
  const heads = [base && `extends ${base}`, rest && `${isClass ? 'implements' : 'extends'} ${rest}`].filter(Boolean);
  const lines = [...members].map(([member, form]) => {
    if (form === 'property') return isClass ? `${member} = () => 1;` : `${member}: () => number;`;
    if (form === 'method') return isClass ? `${member}() { return 1; }` : `${member}(): number;`;
    return `get ${member}(): () => number${isClass ? ' { return () => 1; }' : ';'}`;
  });
  const text = `${isClass ? 'class' : 'interface'} ${name}${own} ${heads.join(' ')} {\n${lines.map((line) => `  ${line}\n`).join('')}}\n`;
  return `${aliases.join('')}${isHidden ? `export function hide${name}() {\n${text}return ${name};\n}` : `export ${text}`}\n`;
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
    const made = `import { made } from '${place.includes('/deep/') ? '..' : '.'}/made';\n`;
    return [
      place,
      (own.some(({ link }) => link === 'made') ? made : '') + importing(needed, place) + own.map(textOf).join('\n'),
    ];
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
  const made = 'export declare function made<T extends object>(): new () => T;\n';
  return {
    ...Object.fromEntries(texts),
    'src/made.ts': made,
    'src/uses.ts': `${uses}${using.join('\n')}\nexport {};\n`,
  };
}

/** Where a value of a type gets a member from: the first declaration in every line of descent. */
const nearest = (type: Type, member: string): Type[] =>
  type.members.has(member)
    ? [type]
    : type.parents
        .filter((one) => !type.isClass || one.isClass || type.link === 'made')
        .flatMap((one) => through(type, one, member));

/** Behind `Partial<Type0>` the compiler only knows one property of a name, the first. */
const through = ({ link }: Type, parent: Type, member: string): Type[] =>
  nearest(parent, member).slice(0, link === 'partial' && !parent.isClass ? 1 : undefined);

/** For every type that declares a member, the declarations above it that it stands for. */
function standsFor(types: readonly Type[], member: string): Map<Type, Set<Type>> {
  const pairs = new Map(types.map((type) => [type, new Set<Type>()]));
  for (const type of types)
    for (const parent of type.parents)
      for (const above of through(type, parent, member)) {
        // `class Type2 extends Type1 implements Type0`: what it takes from `Type1` has to do for `Type0`.
        const keeps = !parent.isClass && type.isClass && type.link !== 'made';
        const bases = type.parents.filter((one) => one.isClass);
        const own = type.members.has(member) ? [type] : keeps ? bases.flatMap((one) => nearest(one, member)) : [];
        for (const one of own) if (one !== above) pairs.get(one)!.add(above);
      }
  for (const found of pairs.values()) for (const one of found) for (const next of pairs.get(one)!) found.add(next);
  return pairs;
}

test('refs and context name every other type that declares the member, and nothing used is called unused', async () => {
  await fc.assert(
    fc.asyncProperty(families, async (types) => {
      const files = filesOf(types);
      await withProject(files, (db) => {
        for (const type of types.filter(({ isHidden }) => !isHidden)) {
          for (const member of type.members.keys()) {
            const asked = `${type.name}.${member}`;
            const above = standsFor(types, member);
            const others = (chosen: (other: Type) => boolean, place: string): string[] =>
              types
                .filter((other) => other !== type && other.members.has(member) && chosen(other))
                .map((other) => `${place} ${other.isHidden ? member : other.name} ${other.file} ${other.uses}`);
            const found = relatedMembers(db, asked).map(
              ({ shortName, file, place, uses }) => `${place} ${shortName.split('.')[0]} ${file} ${uses}`,
            );
            expect(found.sort()).toEqual(
              [
                ...others((other) => above.get(type)!.has(other), 'above'),
                ...others((other) => above.get(other)!.has(type), 'below'),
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
      expect(
        complaints(files).filter((one) => !/accessor|property|properties in common|incorrectly/.test(one)),
      ).toEqual([]);
    }),
    { numRuns: RUNS },
  );
});
