import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { projectAround } from '../../src/platform/project-root.js';
import { runCli } from '../support/cli.js';
import { programs } from '../support/program.js';
import { TestProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

test('a command answers the same in every folder of a project, about paths from that folder too', async () => {
  await fc.assert(
    fc.asyncProperty(programs, fc.nat(), fc.nat(), async ({ files, units }, pick, depth) => {
      const project = new TestProject(files);
      try {
        project.commitAll();
        const paths = Object.keys(files);
        const file = paths[pick % paths.length]!;
        const steps = posix.dirname(paths[(pick + depth) % paths.length]!).split('/');
        const folder = steps.slice(0, 1 + (depth % steps.length)).join('/');
        const inside = { root: join(project.root, folder), cache: project.cache, home: project.home };
        const { selector } = units[pick % units.length]!;
        await runCli(project, ['map']);
        const same = [['map'], ['map', file], ['map', posix.dirname(file)], ['trace', selector], ['refs', selector]];
        await Promise.all([
          ...[...same, ['code', `${file}:1-2`], ['health'], ['dead', file]].map(async (argv) => {
            const [here, there] = await Promise.all([runCli(project, argv), runCli(inside, argv)]);
            expect(there, argv.join(' ')).toEqual(here);
          }),
          ...[
            ['map', file],
            ['map', folder],
            ['similar', file],
            ['dead', posix.dirname(file)],
            ['health', posix.dirname(file)],
          ].map(async (argv) => {
            const near = [...argv.slice(0, -1), posix.relative(folder, argv.at(-1)!) || '.', '--result-only'];
            const [here, there] = await Promise.all([
              runCli(project, [...argv, '--result-only']),
              runCli(inside, near),
            ]);
            expect(there, near.join(' ')).toEqual(here);
          }),
        ]);
      } finally {
        await project.delete();
      }
    }),
    { numRuns: Math.ceil(RUNS / 4) },
  );
});

test('a project is the nearest folder with settings or a repository, unless that ignores where somebody works', async () => {
  const levels = fc.array(
    fc.record({ settings: fc.boolean(), git: fc.boolean(), ignoresAt: fc.option(fc.nat(4), { freq: 1 }) }),
    { minLength: 1, maxLength: 4 },
  );
  const places = realpathSync(mkdtempSync(join(tmpdir(), 'scip-query-test-')));
  const before = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] };
  let made = 0;
  try {
    await fc.assert(
      fc.asyncProperty(levels, fc.option(fc.nat(3)), async (given, home) => {
        const folders = given.map((_, at) =>
          join(places, `${made}`, ...given.slice(0, at + 1).map((__, step) => `f${step}`)),
        );
        made += 1;
        mkdirSync(folders.at(-1)!, { recursive: true });
        // The lowest ones first, so that no repository takes another one into itself.
        for (const [at, { settings, git, ignoresAt }] of [...given.entries()].reverse()) {
          if (settings) writeFileSync(join(folders[at]!, '.scipquery.json'), '{}');
          if (!git) continue;
          execFileSync('git', ['init', '-q', folders[at]!]);
          if (ignoresAt !== null) writeFileSync(join(folders[at]!, '.gitignore'), `f${ignoresAt}/\n`);
        }
        const homeFolder = home === null || home >= folders.length ? join(places, 'home') : folders[home]!;
        process.env['HOME'] = process.env['USERPROFILE'] = homeFolder;
        const last = folders.length - 1;
        const marked = given.findLastIndex(({ settings, git }) => settings || git);
        const isPastHome = home !== null && home < last && home >= marked;
        const ignored = !given[marked]?.settings && (given[marked]?.ignoresAt ?? -1) > marked;
        const own = marked < 0 || isPastHome || (ignored && given[marked]!.ignoresAt! <= last);
        await expect(Promise.resolve(projectAround(folders[last]!))).resolves.toBe(folders[own ? last : marked]);
      }),
      { numRuns: RUNS },
    );
  } finally {
    Object.assign(process.env, before);
    rmSync(places, { recursive: true, force: true });
  }
});
