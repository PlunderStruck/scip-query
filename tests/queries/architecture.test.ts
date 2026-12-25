import fc from 'fast-check';
import { expect, test } from 'vitest';
import type { ArchitectureConfig } from '../../src/domain/config-types.js';
import { architecture, architectureFindingIdentities } from '../../src/queries/graph/architecture.js';
import { health } from '../../src/queries/health/health.js';
import { checkProgramsWith, type IndexedProgram } from '../support/check-programs.js';
import { MAIN } from '../support/program.js';
import { withProject } from '../support/project.js';

const NAMES = ['core', 'data', 'view', 'rest'] as const;
type Name = (typeof NAMES)[number];

/** Which files a boundary takes, said in one of the ways a config can say it. */
interface Claim {
  boundary: Name;
  file: number;
  how: 'file' | 'folder' | 'folder/' | 'folder/*' | 'folder/**';
}

type Rules = typeof rules extends fc.Arbitrary<infer T> ? T : never;

const claims = fc.array(
  fc.record<Claim>({
    boundary: fc.constantFrom(...NAMES),
    file: fc.nat(99),
    how: fc.constantFrom('file', 'file', 'file', 'folder', 'folder/', 'folder/*', 'folder/**'),
  }),
  { minLength: 1, maxLength: 9, size: 'max' },
);
const rules = fc.record({
  allowed: fc.dictionary(fc.constantFrom(...NAMES), fc.uniqueArray(fc.constantFrom(...NAMES)), { maxKeys: 4 }),
  requireCompletePolicy: fc.boolean(),
  requireCompleteCoverage: fc.boolean(),
  requireAcyclic: fc.boolean(),
  requireMinimalPolicy: fc.boolean(),
  maxBoundaryFanOut: fc.option(fc.nat(2), { nil: undefined }),
  maxBoundaryFiles: fc.option(fc.nat(4), { nil: undefined }),
  requireResolvedBoundaries: fc.boolean(),
  single: fc.dictionary(
    fc.constantFrom(...NAMES),
    fc.record({ maxFiles: fc.nat(3), subUnits: fc.constantFrom('file', 'directory') }, { requiredKeys: [] }),
    { maxKeys: 4 },
  ),
  tests: fc.option(fc.nat(99), { nil: undefined }),
});

/** The names, each with those it depends on and that depend on it, from steps such as `core data`. */
function circlesIn(steps: readonly string[]): Set<string> {
  const pairs = steps.map((step) => step.split(' ') as [string, string]).filter(([from, to]) => from !== to);
  const reaches = (from: string): Set<string> => {
    const found = new Set<string>();
    const waiting = [from];
    for (const name of waiting)
      for (const [source, target] of pairs)
        if (source === name && !found.has(target)) {
          found.add(target);
          waiting.push(target);
        }
    return found;
  };
  const names = [...new Set(pairs.flat())].sort();
  return new Set(
    names.flatMap((name) => {
      const around = names.filter((other) => reaches(name).has(other) && reaches(other).has(name));
      return around.length > 1 ? around.join(' ') : [];
    }),
  );
}

const folderOf = (file: string): string => file.slice(0, file.lastIndexOf('/'));

test('architecture says exactly which declared rules the imports break, and health repeats it', () =>
  checkProgramsWith(fc.tuple(claims, rules), (program, [claimed, required]) => compare(program, claimed, required)));

test('architecture finds the circles between boundaries and inside them', async () => {
  const folders = ['src', 'src/data', 'src/data/deep', 'src/view'];
  const tangles = fc.record({
    files: fc.array(fc.constantFrom(...folders), { minLength: 2, maxLength: 7, size: 'max' }),
    imports: fc.uniqueArray(fc.tuple(fc.nat(6), fc.nat(6)), { maxLength: 14, size: 'max', selector: String }),
    owners: fc.array(fc.constantFrom(...NAMES.slice(0, 3)), { minLength: 7, maxLength: 7 }),
    hasOne: fc.boolean(),
  });
  await fc.assert(
    fc.asyncProperty(tangles, rules, async ({ files: places, imports: pairs, owners, hasOne }, required) => {
      const paths = places.map((folder, at) => `${folder}/part${at}.ts`);
      const files: Record<string, string> = {};
      const imports = paths.flatMap((file, at) => {
        const targets = pairs.flatMap(([from, to]) =>
          from % paths.length === at && to % paths.length !== at ? to % paths.length : [],
        );
        const used = [...new Set(targets)];
        files[file] = [
          ...used.map((to) => `import { part${to} } from '${'../'.repeat(file.split('/').length - 1)}${paths[to]}';`),
          `export const part${at} = (): unknown => [${used.map((to) => `part${to}`).join(', ')}];\n`,
        ].join('\n');
        return used.map((to) => ({ file, target: paths[to]! }));
      });
      const claimed = paths
        .map((_, file): Claim => ({ boundary: hasOne ? 'core' : owners[file]!, file, how: 'file' }))
        // Files are taken in the order of their names.
        .map((claim, at) => ({ ...claim, file: Object.keys(files).sort().indexOf(paths[at]!) }));
      await withProject(files, (_, project) => compare({ files, imports, project }, claimed, required));
    }),
  );
});

/** Works out from the imports alone what breaks the rules, and compares. */
function compare(
  program: Pick<IndexedProgram, 'files' | 'project'> & { imports: readonly { file: string; target: string }[] },
  claimed: readonly Claim[],
  { allowed, tests, single, ...required }: Rules,
): void {
  const files = Object.keys(program.files).sort();
  const testFolder = tests === undefined ? undefined : folderOf(files[tests % files.length]!);
  const isTest = (file: string): boolean => testFolder !== undefined && file.startsWith(`${testFolder}/`);
  const owners = new Map(files.map((file) => [file, new Set<Name>()]));
  const paths = new Map<Name, Set<string>>();
  for (const { boundary, file: at, how } of claimed) {
    const file = files[at % files.length]!;
    const folder = folderOf(file);
    paths.set(boundary, (paths.get(boundary) ?? new Set()).add(how.replace('folder', folder).replace('file', file)));
    for (const other of files) {
      const takes =
        how === 'file'
          ? other === file
          : how === 'folder/*'
            ? folderOf(other) === folder
            : other.startsWith(`${folder}/`);
      if (takes) owners.get(other)!.add(boundary);
    }
  }
  const names = [...paths.keys()].sort();
  const config: ArchitectureConfig = {
    boundaries: names.map((name) => ({ name, paths: [...paths.get(name)!], ...single[name] })),
    allowedDependencies: Object.fromEntries(Object.entries(allowed).filter(([name]) => names.includes(name as Name))),
    ...required,
    ...(testFolder !== undefined && { testPaths: [testFolder] }),
  };
  const db = program.project.open({ architecture: config });
  try {
    const report = architecture(db);
    const only = (file: string): Name | undefined => {
      const all = [...owners.get(file)!];
      return all.length === 1 ? all[0] : undefined;
    };

    // Pairs of files on both sides of each dependency.
    const between = new Map<string, Set<string>>();
    const byTests = new Set<string>();
    for (const { file, target } of program.imports) {
      const [from, to] = [only(file), only(target)];
      if (from === undefined || to === undefined || from === to) continue;
      const key = `${from} ${to}`;
      if (isTest(file) || isTest(target)) byTests.add(key);
      else between.set(key, (between.get(key) ?? new Set()).add(`${file} ${target}`));
    }
    const counted = (edges: typeof report.edges): string[] =>
      edges.map(({ from, to, fileEdgeCount }) => `${from} ${to} ${fileEdgeCount}`).sort();
    const mayNot = (key: string): boolean => {
      const [from, to] = key.split(' ') as [Name, Name];
      return config.allowedDependencies![from] !== undefined && !config.allowedDependencies![from].includes(to);
    };
    const expected = [...between].map(([key, pairs]) => [key, `${key} ${pairs.size}`] as const);
    expect(counted(report.edges)).toEqual(expected.map(([, row]) => row).sort());
    expect(counted(report.forbiddenEdges)).toEqual(expected.flatMap(([key, row]) => (mayNot(key) ? row : [])).sort());

    expect(report.coverage.unmappedFiles).toEqual(
      files.filter((file) => owners.get(file)!.size === 0 && !isTest(file)),
    );
    expect(report.coverage.ambiguousFiles).toEqual(
      files.flatMap((file) => {
        const boundaries = [...owners.get(file)!].sort();
        return boundaries.length > 1 && !isTest(file) ? { file, boundaries } : [];
      }),
    );

    const circles = circlesIn([...between.keys()]);
    expect(report.cycles.map(({ boundaries }) => boundaries.join(' ')).sort()).toEqual([...circles].sort());

    const owned = (name: Name): number => files.filter((file) => only(file) === name && !isTest(file)).length;
    const unused = Object.entries(config.allowedDependencies!).flatMap(([from, targets]) =>
      owned(from as Name) === 0
        ? []
        : targets
            .filter(
              (to) => names.includes(to as Name) && !between.has(`${from} ${to}`) && !byTests.has(`${from} ${to}`),
            )
            .map((to) => `${from} ${to}`),
    );
    expect(report.staleAllowances.map(({ from, to }) => `${from} ${to}`).sort()).toEqual(unused.sort());

    const { maxBoundaryFanOut = Infinity, maxBoundaryFiles = Infinity } = required;
    const over = names.flatMap((name) => {
      const uses = [...between.keys()].filter((key) => key.startsWith(`${name} `)).length;
      return [
        ...(uses > maxBoundaryFanOut ? [`${name} fan-out ${uses}`] : []),
        ...(owned(name) > (single[name]?.maxFiles ?? maxBoundaryFiles) ? [`${name} files ${owned(name)}`] : []),
      ];
    });
    expect(
      report.boundaryLimits.map(({ boundary, kind, observed }) => `${boundary} ${kind} ${observed}`).sort(),
    ).toEqual(over.sort());

    // The main file and files that only pass on what others declare connect parts, so they close no circle.
    const connects = (file: string): boolean => file === MAIN;
    const inside = names.flatMap((name) => {
      const part = single[name]?.subUnits === 'file' ? (file: string) => file : folderOf;
      const within = program.imports.filter(({ file, target }) =>
        [file, target].every((one) => only(one) === name && !isTest(one) && !connects(one)),
      );
      const steps = within.map(({ file, target }) => `${part(file)} ${part(target)}`);
      return [...circlesIn(steps)].map((parts) => ({
        key: `${name}: ${parts}`,
        files: within.flatMap(({ file, target }) =>
          part(file) !== part(target) && [file, target].every((one) => parts.split(' ').includes(part(one)))
            ? file
            : [],
        ),
      }));
    });
    expect(
      report.coarseBoundaries.map(({ boundary, subUnits }) => `${boundary}: ${subUnits.join(' ')}`).sort(),
    ).toEqual(inside.map(({ key }) => key).sort());

    const missing = names.filter((name) => config.allowedDependencies![name] === undefined);
    const broken =
      report.forbiddenEdges.length +
      over.length +
      (required.requireCompletePolicy ? missing.length : 0) +
      (required.requireCompleteCoverage
        ? report.coverage.unmappedFiles.length + report.coverage.ambiguousFiles.length
        : 0) +
      (required.requireAcyclic ? circles.size : 0) +
      (required.requireResolvedBoundaries ? inside.length : 0) +
      (required.requireMinimalPolicy ? unused.length : 0);
    // Health is about code that ships, so it leaves out what only tests do.
    const onlyTests = [...byTests].filter((key) => mayNot(key) && !between.has(key));
    expect(architectureFindingIdentities(report)).toHaveLength(broken + onlyTests.length);
    const findings = health(db).findings.filter(({ rule }) => rule === 'architecture');
    expect(findings).toHaveLength(broken);
    for (const { from, to } of report.forbiddenEdges) {
      const { sites } = findings.find(({ id }) => id === `architecture:${from}:${to}`)!;
      const importers = [...between.get(`${from} ${to}`)!].map((pair) => pair.split(' ')[0]);
      expect(new Set(sites.map(({ file }) => file))).toEqual(new Set(importers));
    }
    if (!required.requireResolvedBoundaries) return;
    for (const { key, files: importers } of inside) {
      const id = `architecture:inside:${key.replace(': ', ':').replaceAll(' ', '+')}`;
      const { sites } = findings.find((finding) => finding.id === id)!;
      expect(new Set(sites.map(({ file }) => file))).toEqual(new Set(importers));
    }
  } finally {
    db.close();
  }
}

test('a test may use what the code it tests may use, and what may use that code', async () => {
  const some = fc.uniqueArray(fc.constantFrom(...NAMES), { maxLength: 4 });
  await fc.assert(
    fc.asyncProperty(
      fc.dictionary(fc.constantFrom(...NAMES), some, { maxKeys: 4 }),
      fc.array(
        fc.record({
          tested: fc.constantFrom(...NAMES),
          uses: some,
          // Below `tests` as the code is below `src`, or anywhere, with an import of the file it tests.
          place: fc.constantFrom('mirrored', 'elsewhere', 'elsewhere without it', 'not named after it'),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      async (allowed, plans) => {
        const files = Object.fromEntries(
          NAMES.map((name) => [`src/${name}/${name}.ts`, `export const ${name} = 1;\n`]),
        );
        const tests = plans.map(({ tested, uses, place }, at) => {
          const taken = place === 'elsewhere' ? [...new Set([tested, ...uses])] : uses;
          const file = {
            mirrored: `tests/${tested}/${tested}.test.ts`,
            elsewhere: `tests/${at}/${tested}.test.ts`,
            'elsewhere without it': `tests/${at}/${tested}.test.ts`,
            'not named after it': `tests/${at}/all.test.ts`,
          }[place];
          files[file] = taken
            .map((name) => `import { ${name} } from '../../src/${name}/${name}';\n${name};\n`)
            .join('');
          return { file, tested, taken, isKnown: place === 'mirrored' || taken.includes(tested), place };
        });
        const reach = (from: string): Set<string> => {
          const found = new Set<string>();
          const waiting = [from];
          for (const name of waiting)
            for (const next of allowed[name] ?? [])
              if (!found.has(next)) {
                found.add(next);
                waiting.push(next);
              }
          return found;
        };
        const expected = new Set(
          tests
            // The last one written under a name is the one that is there.
            .filter(({ file }, at) => tests.findLastIndex((other) => other.file === file) === at)
            .filter(({ isKnown, place }) => isKnown && place !== 'not named after it')
            .filter(({ tested }) => [tested, ...reach(tested)].every((name) => allowed[name] !== undefined))
            .flatMap(({ file, tested, taken }) =>
              taken
                .filter((name) => name !== tested && !reach(tested).has(name) && !reach(name).has(tested))
                .map((name) => `${file} ${tested} ${name}`),
            ),
        );
        const boundaries = NAMES.map((name) => ({ name, paths: [`src/${name}`] }));
        await withProject(files, (_, project) => {
          const db = project.open({ architecture: { boundaries, allowedDependencies: allowed, testPaths: ['tests'] } });
          try {
            const report = architecture(db);
            const found = report.testBoundaryViolations.map(
              ({ testFile, ownerBoundary, importedBoundary }) => `${testFile} ${ownerBoundary} ${importedBoundary}`,
            );
            expect(found.sort()).toEqual([...expected].sort());
            expect(architectureFindingIdentities(report)).toHaveLength(found.length);
          } finally {
            db.close();
          }
        });
      },
    ),
  );
});
