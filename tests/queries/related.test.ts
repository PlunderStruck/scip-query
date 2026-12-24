import fc from 'fast-check';
import { expect, test } from 'vitest';
import { fileMap, type Declared } from '../../src/queries/map/file-map.js';
import { refs, relatedMembers } from '../../src/queries/navigation/refs.js';
import type { ScipDatabase } from '../../src/storage/db.js';
import { complaints } from '../support/compiler.js';
import { families, familyFiles, type Type } from '../support/families.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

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

/** Other places than an import that name something. */
const filesUsing = (db: ScipDatabase, name: string): string[] =>
  [...new Set(refs(db, name).flatMap(({ use, relativePath }) => (use ? [relativePath] : [])))].sort();

const leafOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).replace(/\(\)$|^<get>/g, '');

test('refs and map name every other type that declares the member, and nothing used is called unused', async () => {
  await fc.assert(
    fc.asyncProperty(families, async (types) => {
      const files = familyFiles(types);
      await withProject(files, (db) => {
        const declared = new Map(
          [...new Set(types.map(({ file }) => file))]
            .flatMap((file) => fileMap(db, file).declarations)
            .map((node): [string, Declared] => [node.shortName, node]),
        );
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
          const row = declared.get(type.name)!;
          expect(row.usedBy).toEqual(filesUsing(db, type.name).filter((file) => file !== type.file));
          for (const [member, form] of type.members) {
            const { usedBy, usedThroughBase } = row.children.find(({ shortName }) => leafOf(shortName) === member)!;
            // The lines that `refs` puts beside the member it was asked about are of the members above it.
            const above = [...standsFor(types, member).get(type)!].some(({ uses }) => uses > 0);
            expect([usedBy, form && usedThroughBase]).toEqual([
              type.uses > 0 ? ['src/uses.ts'] : [],
              type.uses === 0 && above ? ['src/uses.ts'] : [],
            ]);
          }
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
