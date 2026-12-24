import fc from 'fast-check';
import { expect, test } from 'vitest';
import type { ArchitectureConfig } from '../../src/domain/config-types.js';
import { architecture, architectureFindingIdentities } from '../../src/queries/graph/architecture.js';
import { health } from '../../src/queries/health/health.js';
import { checkProgramsWith } from '../support/check-programs.js';

const NAMES = ['core', 'data', 'view', 'rest'] as const;
type Name = (typeof NAMES)[number];

/** Which files a boundary takes, said in one of the ways a config can say it. */
interface Claim {
  boundary: Name;
  file: number;
  how: 'file' | 'folder' | 'folder/' | 'folder/*' | 'folder/**';
}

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
  tests: fc.option(fc.nat(99), { nil: undefined }),
});

const folderOf = (file: string): string => file.slice(0, file.lastIndexOf('/'));

test('architecture says exactly which declared rules the imports break, and health repeats it', async () => {
  await checkProgramsWith(fc.tuple(claims, rules), (program, [claimed, { allowed, tests, ...required }]) => {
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
      boundaries: names.map((name) => ({ name, paths: [...paths.get(name)!] })),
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

      const reaches = (from: string): Set<string> => {
        const found = new Set<string>();
        const waiting = [from];
        for (const name of waiting)
          for (const key of between.keys()) {
            const [source, target] = key.split(' ') as [string, string];
            if (source === name && !found.has(target)) {
              found.add(target);
              waiting.push(target);
            }
          }
        return found;
      };
      const circles = new Set(
        names.flatMap((name) => {
          const around = names.filter((other) => reaches(name).has(other) && reaches(other).has(name));
          return around.length > 1 ? around.join(' ') : [];
        }),
      );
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
          ...(owned(name) > maxBoundaryFiles ? [`${name} files ${owned(name)}`] : []),
        ];
      });
      expect(
        report.boundaryLimits.map(({ boundary, kind, observed }) => `${boundary} ${kind} ${observed}`).sort(),
      ).toEqual(over.sort());

      const missing = names.filter((name) => config.allowedDependencies![name] === undefined);
      const broken =
        report.forbiddenEdges.length +
        over.length +
        (required.requireCompletePolicy ? missing.length : 0) +
        (required.requireCompleteCoverage
          ? report.coverage.unmappedFiles.length + report.coverage.ambiguousFiles.length
          : 0) +
        (required.requireAcyclic ? circles.size : 0) +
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
    } finally {
      db.close();
    }
  });
});
