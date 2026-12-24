import { setImmediate } from 'node:timers/promises';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { nameInFile } from '../../src/domain/scip-symbol.js';
import { leftOut, readAnswer, type Row } from '../support/answers.js';
import { runCli } from '../support/cli.js';
import { TestProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';
import { HUB, MAIN, type Sizes, sizes, sprawl, worked } from '../support/sprawl.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- the shape of each JSON result is what the test reads */

interface Answer {
  argv: string[];
  /** What to type for the whole of it, instead of `--full`. */
  full?: string[];
  /** The rows a person needs, as one string each: from the text and from the JSON. */
  said(rows: readonly Row[], text: string): string[];
  known(result: any): string[];
  /** Lines that count something else than those rows. */
  besides?: RegExp;
}

const at = ({ file, line }: Row): string => `${file}:${line}`;
const filesOf = (rows: readonly Row[]): string[] => rows.flatMap(({ file }) => file ?? []);
const placed = (rows: readonly Row[]): Row[] => rows.filter(({ line }) => line !== undefined);
const leaf = (name: string): string => name.slice(name.lastIndexOf('.') + 1);
const list = (text: string): string[] => text.split(', ').filter((name) => name && !name.startsWith('… '));

/** `12-40 name` below a file, or beside it. */
const declarations = (rows: readonly Row[]): string[] =>
  placed(rows).map(({ file, text }) => `${file}:${/^\d+(?:-\d+)? \S+/.exec(text)}`);
const declared = ({ file, startLine, endLine, name }: any): string =>
  `${file}:${startLine === endLine ? startLine : `${startLine}-${endLine}`} ${name}`;
const unused = (rows: readonly Row[]): string[] => [
  ...rows
    .filter(({ file, line, text }) => file && !line && /^\d/.test(text))
    .map(({ file, text }) => `${file} ${text}`),
  ...declarations(rows),
];
const edges = ({ callers, callees }: any): string[] => [
  ...callers.map(({ file, site }: any) => `${file}:${site.line}`),
  ...callees.map(({ file, shortName, site }: any) => `${file} ${shortName} ${site.line}`),
];
const edgesIn = (rows: readonly Row[]): string[] =>
  rows.flatMap((row) => {
    if (!row.file) return [];
    if (/^Used by \d/.test(row.below)) return row.line ? [at(row)] : [];
    if (!/^Calls\b/.test(row.below)) return [];
    return list(row.text).map((call) => `${row.file} ${call}`);
  });

/** `src/a.ts:12 name` anywhere in a line, and `src/: a.ts:12 name, b.ts:4 other`. */
function places(text: string): string[] {
  return text.split('\n').flatMap((line) => {
    const [, folder = ''] = /^\s*(\S+\/): /.exec(line) ?? [];
    return [...line.matchAll(/([\w./-]+\.\w+:\d+)(?: (\w+))?/g)].map(([, place]) => `${folder}${place}`);
  });
}
const siteOf = ({ file, line }: any): string => `${file}:${line}`;

/** A finding is where it is, or what it says when it is in several places or in none. */
const findingOf = ({ sites, summary }: any): string => (sites.length === 1 ? siteOf(sites[0]) : summary);
const findingsIn = (rows: readonly Row[]): string[] =>
  rows.flatMap((row) =>
    row.detail || row.text.startsWith('… ')
      ? []
      : row.line
        ? at(row)
        : row.file || row.text === row.below
          ? []
          : row.text,
  );
/** The places a finding leaves out are not findings. */
const PLACES = /… \d+ more places? \(--full\)$/gm;

const ANSWERS: Answer[] = [
  {
    argv: ['refs', 'hub'],
    said: (rows) =>
      rows.flatMap(({ file, text }) =>
        file
          ? text.split('; ').flatMap((part) => {
              const [, use, lines] = /^(?:\S+: )?(\w+) (.*)$/.exec(part) ?? [];
              return use ? list(lines!).map((line) => `${file}:${line} ${use}`) : [];
            })
          : [],
      ),
    known: ({ references }) =>
      references.map(
        ({ relativePath, line, use, evidence }: any) =>
          `${relativePath}:${line} ${evidence === 'indexed-definition' ? 'definition' : (use ?? 'reference')}`,
      ),
    // The files whose lines are left out have a list of their own.
    besides: / more files? \(--full\)$/gm,
  },
  {
    argv: ['affected', 'hub'],
    said: (rows) => rows.flatMap(({ file, below }) => (file ? [`${file}, ${/^\d+/.exec(below)}`] : [])),
    known: ({ affected }) => [...new Set<string>(affected.map(({ file, depth }: any) => `${file}, ${depth}`))],
  },
  { argv: ['deps', MAIN], said: filesOf, known: (rows) => rows.map((row: any) => row.relativePath) },
  { argv: ['rdeps', HUB], said: filesOf, known: (rows) => rows.map((row: any) => row.relativePath) },
  { argv: ['call-graph', 'hub'], said: edgesIn, known: ({ callGraph }) => edges(callGraph) },
  {
    argv: ['outline', HUB],
    said: (rows) => rows.filter(({ line }) => line).map(({ text }) => text.replace(/\s+\(\d+ inside\)$/, '')),
    known: (roots) => {
      const all = (nodes: any[]): string[] =>
        nodes.flatMap(({ symbol, startLine, endLine, shortName, children }) => [
          ...(symbol.endsWith('/')
            ? []
            : [`${startLine === endLine ? startLine : `${startLine}-${endLine}`}  ${leaf(shortName)}`]),
          ...all(children),
        ]);
      return all(roots);
    },
  },
  {
    argv: ['dead', '--exports'],
    said: unused,
    known: ({ files, testOnlyFiles, declarations: own, testOnlyDeclarations, needlessExports }) => [
      ...[...files, ...testOnlyFiles].map(({ file, loc }: any) => `${file} ${loc}`),
      ...[...own, ...testOnlyDeclarations, ...needlessExports].map(declared),
    ],
  },
  {
    argv: ['cleanup-plan'],
    said: unused,
    known: ({ files, declarations: own }) => [
      ...files.map(({ file, loc }: any) => `${file} ${loc}`),
      ...own.map(declared),
    ],
  },
  {
    argv: ['cycles'],
    said: (rows) =>
      rows.flatMap(({ text }) => {
        const [, amount, folder = '', way] = /^(\d+) files(?: in (\S+))?: (.*) → \S+$/.exec(text) ?? [];
        return way ? [`${amount}: ${way.split(' → ').map((step) => folder + step)}`] : [];
      }),
    known: (circles) =>
      circles.map(
        ({ files, steps }: any) => `${files.length}: ${steps.map(({ from, line }: any) => `${from}:${line}`)}`,
      ),
  },
  {
    argv: ['health'],
    said: findingsIn,
    known: ({ findings }) => findings.map(findingOf),
    besides: PLACES,
  },
  {
    argv: ['review'],
    said: (rows) => {
      const under = (title: RegExp): Row[] => rows.filter(({ below, text }) => title.test(below) && text !== below);
      return [
        ...findingsIn(under(/^(?:New findings|Worse than before|Fixed): /)).map((row) =>
          row.replace(/^\[[\w-]+\] /, ''),
        ),
        ...placed(under(/^(?:Functions by|Other changed)/)).map(at),
        ...filesOf(under(/^Unchanged files/)),
      ];
    },
    known: ({ findings, functions, importers }) => [
      ...findings.filter(({ change }: any) => change !== 'same').map(findingOf),
      ...functions
        .map(({ before, after }: any) => after ?? before)
        .filter(({ name }: any) => !/^\(/.test(name))
        .map(siteOf),
      ...importers,
    ],
    besides: PLACES,
  },
  {
    argv: ['diff-impact'],
    said: (rows) => rows.flatMap(({ file, below }) => (file ? [`${below.slice(0, 13)} ${file}`] : [])),
    known: ({ changedSymbols, outsideSymbols, affectedConsumers }) =>
      Object.entries({
        'Changed symbo': changedSymbols,
        'Changed lines': outsideSymbols,
        'Files that us': affectedConsumers,
      }).flatMap(([title, all]) => [...new Set(all.map(({ file }: any) => `${title} ${file}`))] as string[]),
    besides: / more$/gm,
  },
  {
    argv: ['diff-impact', '--full'],
    full: [],
    said: (rows) =>
      rows
        .flatMap(({ file, text, below }) =>
          /lines outside/.test(below) ? [] : list(text).map((name) => `${file} ${name}`),
        )
        .filter((row) => !row.startsWith('undefined')),
    known: ({ changedSymbols, affectedConsumers }) => [
      ...changedSymbols.map(({ file, shortName, fanIn }: any) => `${file} ${shortName}${fanIn ? ` ${fanIn}` : ''}`),
      ...affectedConsumers.flatMap(({ file, symbols }: any) => symbols.map((name: string) => `${file} ${name}`)),
    ],
  },
  {
    argv: ['affected', 'hub', '--full'],
    full: [],
    said: (rows) => rows.flatMap(({ file, text }) => list(text).flatMap((name) => (file ? `${file} ${name}` : []))),
    known: ({ affected }) =>
      affected.flatMap(({ file, symbol }: any) => (symbol === file ? [] : `${file} ${nameInFile(symbol)}`)),
  },
  {
    argv: ['co-change', '--limit', '5'],
    full: ['--limit', '9999'],
    said: (rows) => rows.flatMap(({ text }) => /^\S+ ↔ \S+ {2}\d+ of [\d and]+(?= commits)/.exec(text)?.[0] ?? []),
    known: ({ pairs }) =>
      pairs.map(({ files, together, changes }: any) => `${files.join(' ↔ ')}  ${together} of ${changes.join(' and ')}`),
  },
  {
    argv: ['system'],
    said: (rows) =>
      rows.flatMap(({ text, below }) => {
        if (text === below || text.startsWith('… ')) return [];
        if (text.startsWith('Connected to nothing: ')) return list(text.slice(22));
        return /^\S+(?: \S+)*? \d+(?= →|; used by|$)/.exec(text)?.[0] ?? [];
      }),
    known: ({ parts }) => parts.map(({ name, files }: any) => `${name} ${files}`),
    besides: / more(?:; used by \d+ parts?)?$/gm,
  },
  {
    argv: ['architecture'],
    said: (rows) =>
      rows
        .filter(
          ({ detail, below, text }) => !detail && text !== below && !/^Every/.test(below) && !text.startsWith('… '),
        )
        .map(({ file, line, text }) => (line ? `${file}:${text}` : (file ?? text))),
    known: ({ forbiddenEdges, testForbiddenEdges, boundaryLimits, staleAllowances, coverage, policyCoverage }) => [
      ...[...forbiddenEdges, ...testForbiddenEdges].map(
        (edge: any) =>
          `${edge.from} → ${edge.to}  ${edge.fileEdgeCount} ${edge.fileEdgeCount === 1 ? 'import' : 'imports'}` +
          (forbiddenEdges.includes(edge) ? '' : ' of or by tests'),
      ),
      ...boundaryLimits.map(({ boundary, observed, limit }: any) => `${boundary}: ${observed} files, at most ${limit}`),
      ...coverage.unmappedFiles,
      ...policyCoverage.missingRows,
      ...staleAllowances.map(({ from, to }: any) => `${from} → ${to}`),
      ...(coverage.brokenImports ?? []).map(({ file, line, specifier }: any) => `${file}:${line} ${specifier}`),
    ],
  },
  {
    argv: ['code', 'hub', 'Wide', '--full'],
    full: [],
    said: (rows) => rows.flatMap(({ text }) => (/^\d+ {2}/.test(text) ? [text] : [])),
    known: ({ entries }) =>
      entries.flatMap(({ results }: any) =>
        results.flatMap(({ startLine, source }: any) =>
          source.split('\n').map((line: string, index: number) => `${startLine + index}  ${line}`),
        ),
      ),
  },
  {
    argv: ['similar'],
    said: (_rows, text) => places(text),
    known: (groups) =>
      groups.flatMap(({ first, copies }: any) => [first, ...copies].map((one) => `${one.file}:${one.startLine}`)),
  },
  {
    argv: ['context', 'hub'],
    said: (rows) => [
      ...edgesIn(rows),
      ...filesOf(rows.filter(({ below }) => /^(?:Used through|Imported or)/.test(below))),
      ...rows.flatMap(({ file, text }) => (file ? [] : (/^\d+(?= {2})/.exec(text) ?? []))),
    ],
    known: ({ context }) => [
      ...edges(context),
      ...context.handedOnBy,
      ...new Set<string>(context.indirect.map(({ file }: any) => file)),
      ...context.source.split('\n').map((_: string, line: number) => String(context.startLine + line)),
    ],
  },
  {
    argv: ['context', HUB],
    said: (rows) =>
      rows.flatMap((row) => {
        if (/^Import/.test(row.below)) return row.file ?? [];
        const [, line, uses] = /^(\d+) .*\((\d+)\)$/.exec(row.text) ?? [];
        return uses
          ? [`${line} (${uses})`]
          : row.below === 'Used only inside' && row.text !== row.below
            ? list(row.text)
            : [];
      }),
    known: ({ context: { exports, imports, importedBy, internal } }) => [
      ...exports.map(({ startLine, usedBy }: any) => `${startLine} (${usedBy.length})`),
      ...imports,
      ...importedBy,
      ...internal,
    ],
  },
  {
    argv: ['context', 'src/parts'],
    said: (rows) => rows.flatMap((row) => (row.line ? at(row) : row.text === '' ? (row.file ?? []) : [])),
    known: ({ context: { files, exports, imports, importedBy } }) => [
      ...files,
      ...exports.map(({ file, startLine }: any) => `${file}:${startLine}`),
      ...imports,
      ...importedBy,
    ],
  },
];

/** What is in one list and not in the other, counting repeats. */
function without(all: readonly string[], those: readonly string[]): string[] {
  const left = [...those];
  return all.filter((one) => {
    const where = left.indexOf(one);
    if (where >= 0) left.splice(where, 1);
    return where < 0;
  });
}

async function withSprawl(size: Sizes, look: (project: TestProject, files: ReadonlySet<string>) => Promise<void>) {
  const project = new TestProject(sprawl(size));
  try {
    // Writing thousands of files takes Windows so long that vitest would take the process for dead.
    await setImmediate();
    project.commitAll();
    const files = project.files();
    for (const at of [1, 2, 3, 4]) {
      const touched = Object.keys(files).filter((file) => /copy\d|far\d*7/.test(file) && at < 4);
      project.write(Object.fromEntries(touched.map((file) => [file, `${files[file]}\n// ${at}`])));
      project.git('commit', '-qam', `change ${at}`, '--allow-empty');
      await setImmediate();
    }
    project.become(worked(files));
    await runCli(project, ['reindex']);
    await look(project, new Set(Object.keys({ ...files, ...project.files() })));
  } finally {
    await project.delete();
  }
}

test('with --full the text has every row of the JSON, and without it says how many it leaves out', async () => {
  await fc.assert(
    fc.asyncProperty(sizes, (size) =>
      withSprawl(size, async (project, files) => {
        const wrong = await Promise.all(
          ANSWERS.map(async ({ argv, full: all = ['--full'], said, known, besides = /^$/g }) => {
            const plain = argv.slice(0, argv.includes('--limit') ? -2 : undefined);
            const [short, full, json] = await Promise.all([
              runCli(project, argv),
              runCli(project, [...plain, ...all]),
              runCli(project, [...plain, ...all, '--result-only']),
            ]);
            const rows = known(JSON.parse(json.out));
            const whole = said(readAnswer(full.out, files), full.out);
            const some = said(readAnswer(short.out, files), short.out);
            const lost = without(rows, whole);
            const invented = [...without(whole, rows), ...without(some, rows)];
            const left = leftOut(short.out.replace(besides, ''));
            if (lost.length + invented.length === 0 && left === rows.length - some.length) return [];
            const missing = `${left} said to be left out, ${rows.length - some.length} are`;
            return { command: argv.join(' '), lost: lost.slice(0, 5), invented: invented.slice(0, 5), missing };
          }),
        );
        expect(wrong.flat()).toEqual([]);
      }),
    ),
    { numRuns: Math.ceil(RUNS / 6) },
  );
});

test('an answer stays short however large the project is', async () => {
  const size: Sizes = {
    users: 1500,
    far: 700,
    folders: 150,
    callees: 300,
    members: 1200,
    unusedFiles: 300,
    unusedFunctions: 400,
    circles: 100,
    copies: 200,
    complex: 80,
    broken: 90,
  };
  await withSprawl(size, async (project) => {
    project.write({ 'src/long.ts': `export const long = '${'x'.repeat(60_000)}';\n`.repeat(3) });
    const questions = [
      ...ANSWERS.map(({ argv }) => argv.filter((word) => word !== '--full')),
      ...[HUB, MAIN, 'src/copies/copy1.ts'].flatMap((file) => [
        ['similar', file],
        ['context', file],
        ['rdeps', file],
        ['outline', file, '--signatures'],
        ['code', file, '--members', 'all'],
      ]),
      ['context', 'src'],
      ['context', 'Wide'],
      ['code', 'src/long.ts'],
      ['code', `${MAIN}:1-5000`],
      ['cleanup-plan', '--verify'],
      ['status'],
      ['doctor'],
    ];
    const answers = await Promise.all(
      questions.map(async (argv) => ({ argv, length: (await runCli(project, argv)).out.length })),
    );
    // About 2,500 tokens, and 6,000 for somebody who asks for source.
    const tooLong = answers.filter(({ argv, length }) => length > (argv[0] === 'code' ? 25_000 : 10_000));
    expect(tooLong).toEqual([]);
    expect(answers.filter(({ length }) => length === 0)).toEqual([]);
  });
});
