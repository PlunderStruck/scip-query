import { setImmediate } from 'node:timers/promises';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { leftOut, readAnswer, type Row } from '../support/answers.js';
import { runCli } from '../support/cli.js';
import { TestProject, withProject, type Files } from '../support/project.js';
import { RUNS } from '../support/runs.js';
import { HUB, MAIN, type Sizes, sizes, sprawl, worked } from '../support/sprawl.js';
import { typedPrograms } from '../support/typed-program.js';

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
const list = (text: string): string[] => text.split(', ').filter((name) => name && !name.startsWith('… '));

/** `12-40 name` below a file, or beside it. */
const declarations = (rows: readonly Row[]): string[] =>
  placed(rows).map(({ file, text }) => `${file}:${/^\d+(?:-\d+)? \S+/.exec(text)}`);
const declared = ({ file, startLine, endLine, name }: any): string =>
  `${file}:${startLine === endLine ? startLine : `${startLine}-${endLine}`} ${name}`;
const unused = (rows: readonly Row[]): string[] => [
  ...rows
    .filter(({ file, line, text }) => file && !line && /^\d/.test(text))
    .map(({ file, text }) => `${file} ${/^\d+/.exec(text)}`),
  ...declarations(rows),
];
/** `use()  src/a.ts:12` below what it calls, or `use()  :12` when it is in the same file, and a last row of names. */
function traced(text: string): string[] {
  const [, up = '', down = ''] =
    /^(?:What|Nothing|Nothing in the project) leads to it.*\n([^]*?)(?:^What it sets off.*\n([^]*))?$(?![^])/m.exec(
      text,
    ) ?? [];
  const found: string[] = [];
  const around: { indent: number; file: string }[] = [];
  /** Where something is that stands elsewhere in the tree is said only once. */
  const placed = new Map<string, string>();
  for (const [side, rows] of [
    ['up', up],
    ['down', down],
  ] as const) {
    around.length = 0;
    for (const line of rows.split('\n')) {
      const indent = line.length - line.trimStart().length;
      if (indent === 0 || line.trim().startsWith('… ')) continue;
      while (around.length > 0 && around.at(-1)!.indent >= indent) around.pop();
      const [, name, file, at] = /^ +(\S.*?) {2}(\S*):(\d+)(?: |$)/.exec(line) ?? [];
      if (name === undefined && line.includes(' ^')) {
        const [again] = line.trim().split('  ');
        found.push(`${side} ${unmarked(again!)} ${placed.get(unmarked(again!))}`);
      } else if (name === undefined) found.push(...list(line.trim()).map((one) => `${side} ${unmarked(one)}`));
      else {
        const place = file || (around.at(-1)?.file ?? HUB);
        found.push(`${side} ${unmarked(name)} ${place}:${at}`);
        placed.set(unmarked(name), `${place}:${at}`);
        around.push({ indent, file: place });
      }
    }
  }
  return found;
}
const unmarked = (name: string): string =>
  name.replace(/(?: \((?:passed on|a circle, back at the start)\)| \?\w*| [\^*]| \+\d+)+$/, '');
const tracedIn = ({ callers, callees }: any): string[] => {
  const all = (nodes: any[], side: string): string[] =>
    nodes.flatMap(({ name, file, line, next, omitted, packages, values }) => [
      `${side} ${name}${side === 'down' && next.length + omitted + packages.length + values.length === 0 ? '' : ` ${file}:${line}`}`,
      ...all(next, side),
    ]);
  return [...all(callers, 'up'), ...all(callees, 'down')];
};

/** The name of a part and how many files it has, which goes without saying for one file. */
const sized = (part: string): string => part.replace(/(\.\w+) 1$/, '$1');
const parts = (text: string): string[] =>
  text
    .split('\n\n')[0]!
    .split('\n')
    .slice(2)
    .flatMap((line) => {
      const [, alone] = /^ {2}Connected to nothing: (.*)$/.exec(line) ?? [];
      return alone ? alone.split(', ').map(sized) : (/^ {2}([^\s…]+(?: \d+)?)/.exec(line)?.slice(1) ?? []);
    });

/** `12-40 function read()` in rows of their own, and `name 12, other 13-14 (2)` together in one. */
const ranges = (text: string): string[] =>
  text
    .split('\n\n')[0]!
    .split('\n')
    .slice(2)
    .flatMap((line) =>
      /^ +\d/.test(line)
        ? /\d+(?:-\d+)?/.exec(line)!.slice()
        : line.includes('…')
          ? []
          : line.split(', ').map((one) => / (\d+(?:-\d+)?)(?: \([^)]*\))?$/.exec(one)![1]!),
    );
const rangesIn = (nodes: any[]): string[] =>
  nodes.flatMap(({ startLine, endLine, children }) => [
    startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`,
    ...rangesIn(children),
  ]);

/** `src/a.ts:12 name` in the rows below a title, which may end with the folder they are all in: `120 in src/`. */
function places(text: string): string[] {
  let folder = '';
  return text.split('\n').flatMap((line) => {
    const found = [...line.matchAll(/([\w./-]+\.\w+:\d+) \w/g)].map(([, place]) => `${folder}${place}`);
    if (found.length === 0) [, folder = ''] = / in (\S+\/)$/.exec(line) ?? [];
    return found;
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
const ANSWERS: Answer[] = [
  {
    argv: ['refs', 'hub'],
    // `12  hub(1);` with its code, and `call 12, 40` where there are many.
    said: (rows) =>
      rows.flatMap((row) => {
        if (!row.file || row.line) return row.file ? at(row) : [];
        const lines = row.text.split('; ').flatMap((part) => /^(?:\S+: )?\w+ (\d+(?:, \d+)*)$/.exec(part)?.[1] ?? []);
        return lines.flatMap(list).map((line) => `${row.file}:${line}`);
      }),
    known: ({ references }) =>
      references
        .filter(({ evidence }: any) => evidence !== 'indexed-definition')
        .map(({ relativePath, line }: any) => `${relativePath}:${line}`),
    // The files whose lines are left out have a list of their own.
    besides: / more files? \(--full\)$/gm,
  },
  {
    argv: ['trace', 'hub', '--depth', '1'],
    said: (_rows, text) => traced(text),
    known: ({ trace }) => tracedIn(trace),
  },
  {
    argv: ['trace', 'hub', '--full'],
    full: [],
    said: (_rows, text) => traced(text),
    known: ({ trace }) => tracedIn(trace),
  },
  {
    argv: ['map'],
    said: (_rows, text) => parts(text),
    known: (found) => found.parts.map(({ name, files }: any) => sized(`${name} ${files}`)),
    besides: / more(?:; ← \d+)?$| more pairs? \(--full\)$/gm,
  },
  {
    argv: ['map', 'src/parts'],
    said: (_rows, text) => parts(text),
    known: (found) => found.parts.map(({ name, files }: any) => sized(`${name.replace('src/parts/', '')} ${files}`)),
  },
  {
    argv: ['map', HUB],
    said: (_rows, text) => ranges(text),
    known: ({ declarations: all }) => rangesIn(all),
    besides: / more files? \(--full\)$/gm,
  },
  {
    argv: ['map', HUB],
    said: (rows) => rows.flatMap(({ file, below }) => (/^(?:Depends|Imported)/.test(below) ? (file ?? []) : [])),
    known: ({ imports, importedBy }) => [...imports, ...importedBy].map(({ file }: any) => file),
    besides: / more declarations? \(--full\)$/gm,
  },
  {
    argv: ['dead', '--exports'],
    said: unused,
    known: ({ files, mentionedFiles, testOnlyFiles, unread, testOnlyDeclarations, needlessExports, ...rest }) => [
      ...[...files, ...mentionedFiles, ...testOnlyFiles].map(({ file, loc }: any) => `${file} ${loc}`),
      ...[...rest.declarations, ...unread, ...testOnlyDeclarations, ...needlessExports].map(declared),
    ],
  },
  ...[[], ['--only', 'dependency-cycle'], ['--only', 'complexity', '--limit', '4']].map(
    (only): Answer => ({
      argv: ['health', ...only],
      said: (rows) =>
        findingsIn(rows).map((row) => {
          const [, amount, folder = '', way] =
            /^(\d+) files(?: in (\S+))?(?:, the shortest way around)?: (.*) → \S+$/.exec(row) ?? [];
          return way ? `${amount} files: ${way.split(' → ').map((step) => folder + step)}` : row;
        }),
      known: ({ findings }) =>
        findings.map((one: any) =>
          one.rule === 'dependency-cycle' ? `${one.files.length} files: ${one.sites.map(siteOf)}` : findingOf(one),
        ),
      besides: /… \d+ more(?: (?:places?|files?) \(--full\)$|\)|$)/gm,
    }),
  ),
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
    known: ({ findings, functions, affected }) => [
      ...findings.filter(({ change }: any) => change !== 'same').map(findingOf),
      ...functions
        .map(({ before, after }: any) => after ?? before)
        .filter(({ name }: any) => !/^\(/.test(name))
        .map(siteOf),
      ...affected.map(({ file }: any) => file),
    ],
    besides: / more$|… \d+ more places? \(--full\)$/gm,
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
    known: ({ sources }) =>
      sources.flatMap(({ startLine, source }: any) =>
        source.split('\n').map((line: string, index: number) => `${startLine + index}  ${line}`),
      ),
  },
  {
    argv: ['similar'],
    said: (_rows, text) => places(text),
    known: (groups) =>
      groups.flatMap(({ first, copies }: any) => [first, ...copies].map((one) => `${one.file}:${one.startLine}`)),
  },
  {
    argv: ['similar', 'src/hard.ts'],
    said: (_rows, text) => [...text.matchAll(/^ {2}(\d+-\d+ \w+)$/gm)].map(([, one]) => one!),
    known: (functions) =>
      functions
        .filter(({ copies, sameCalls }: any) => copies.length + sameCalls.length > 0)
        .map(({ startLine, endLine, name }: any) => `${startLine}-${endLine} ${name}`),
    besides: / more functions? \(--full\)$/gm,
  },
  {
    argv: ['similar', 'src/hard.ts', '--full'],
    full: [],
    said: (_rows, text) => places(text),
    known: (functions) =>
      functions.flatMap(({ copies, sameCalls }: any) =>
        [...copies, ...sameCalls].map((one) => `${one.file}:${one.startLine}`),
      ),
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
  const project = new TestProject({});
  try {
    // Writing thousands of files at once takes Windows so long that vitest would take the process for dead.
    const all = Object.entries(sprawl(size));
    for (let from = 0; from < all.length; from += 200) {
      project.write(Object.fromEntries(all.slice(from, from + 200)));
      await setImmediate();
    }
    project.commitAll();
    await setImmediate();
    const files = project.files();
    for (const at of [1, 2, 3, 4]) {
      const touched = Object.keys(files).filter((file) => /copy\d|far\d*7/.test(file) && at < 4);
      project.write(Object.fromEntries(touched.map((file) => [file, `${files[file]}\n// ${at}`])));
      project.git('commit', '-qam', `change ${at}`, '--allow-empty');
      await setImmediate();
    }
    project.become(worked(files));
    await runCli(project, ['map']);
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

test('the code that refs prints is that of the lines it names, with the name in it', async () => {
  await fc.assert(
    fc.asyncProperty(typedPrograms, fc.nat(999), ({ files }, which) =>
      withProject(files, async (db, project) => {
        const names = db.all<{ name: string }>(
          `SELECT DISTINCT display_name AS name FROM global_symbols g JOIN mentions m ON m.symbol_id = g.id AND m.role = 1
            WHERE display_name GLOB '[a-zA-Z]*' ORDER BY 1`,
        );
        const { name } = names[which % names.length]!;
        const { out } = await runCli(project, ['refs', name]);
        for (const { file, line, text } of readAnswer(out, new Set(Object.keys(files)))) {
          const [, code] = /^\d+ {2}…?(.*?)…?$/.exec(text) ?? [];
          if (!file || !line || !code) continue;
          expect(files[file]!.split('\n')[line - 1]).toContain(code);
          // `super(…)` uses the class above without naming it.
          if (!code.includes('super(')) expect(code).toContain(name === 'constructor' ? 'new ' : name);
        }
      }),
    ),
    { numRuns: Math.ceil(RUNS / 3) },
  );
});

/** Pages that each call forty of the functions which call the hub, so that every one of those has several. */
function pagesUsing(files: Files, pages: number): Files {
  const users = Object.keys(files).filter((file) => /user-of-the-hub-\d+\.ts$/.test(file));
  const page = (at: number): string => {
    const own = users.filter((_, index) => (index + at) % Math.ceil(users.length / 40) === 0);
    const calls = own.map((file) => {
      const name = `use${/(\d+)\.ts$/.exec(file)![1]}`;
      return `import { ${name} } from '../${file.slice(4, -3)}';\n${name}();`;
    });
    return `<script setup lang="ts">\n${calls.join('\n')}\n</script>\n`;
  };
  return Object.fromEntries(Array.from({ length: pages }, (_, at) => [`src/pages/Page${at}.vue`, page(at)]));
}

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
    project.write({
      'src/long.ts': `export const long = '${'x'.repeat(60_000)}';\n`.repeat(3),
      ...pagesUsing(project.files(), 300),
    });
    const questions = [
      ...ANSWERS.map(({ argv }) => argv.filter((word) => word !== '--full')),
      ...[HUB, MAIN, 'src/copies/copy1.ts'].flatMap((file) => [
        ['similar', file],
        ['map', file],
        ['trace', file],
        ['code', file],
      ]),
      ['map', 'src'],
      ['trace', 'Wide'],
      ['trace', 'hub'],
      ['trace', MAIN, 'part1'],
      ['code', 'src/long.ts'],
      ['code', `${MAIN}:1-5000`],
      ['doctor'],
    ];
    // All of them at once leave vitest no time to answer its own test process on a small machine.
    const answers: { argv: string[]; out: string }[] = [];
    const left = questions.values();
    const askOn = async (): Promise<void> => {
      for (const argv of left) answers.push({ argv, out: (await runCli(project, argv)).out });
    };
    await Promise.all(Array.from({ length: 4 }, askOn));
    // About 2,500 tokens, and 6,000 for somebody who asks for source.
    const tooLong = answers.filter(({ argv, out }) => out.length > (argv[0] === 'code' ? 25_000 : 10_000));
    expect(tooLong.map(({ argv, out }) => [...argv, out.length])).toEqual([]);
    expect(answers.filter(({ out }) => out.length === 0)).toEqual([]);
    // What most files use is the last thing to leave out.
    const [hub] = answers.filter(({ argv }) => argv[0] === 'map' && argv[1] === HUB);
    expect(hub!.out).toMatch(/^ {2}\d+-\d+ function hub\(input: number\): number \(\d{4}\)$/m);
    // Every function that components use is there, or counted.
    const [traced] = answers.filter(({ argv }) => argv.join(' ') === 'trace hub');
    const { components } = JSON.parse((await runCli(project, ['trace', 'hub', '--result-only'])).out).trace;
    const [, shown = ''] = /^Used by components.*\n([^]*?)\n\n/m.exec(traced!.out) ?? [];
    const functions = shown.match(/^ {2}\w+\(\)$/gm) ?? [];
    expect(functions.length).toBeGreaterThan(2);
    expect(functions.length + Number(/^ {2}… (\d+) more functions/m.exec(shown)?.[1] ?? 0)).toBe(components.length);
  });
});
