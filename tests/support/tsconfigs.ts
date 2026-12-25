import fc from 'fast-check';
import type { Files } from './project.js';

/** Where the files are that look for `@/target`, and the folders it can stand for. */
export const USERS = [
  'src/page.ts',
  'src/page.test.ts',
  'src/deep/part.ts',
  'tests/page.ts',
  'vite.config.ts',
  'src/old.js',
];
const TARGETS = ['one', 'two', 'three', 'four', 'five'];

const members = fc.oneof(
  fc.constant({}),
  fc.constant({ files: [] }),
  fc.record(
    {
      include: fc.subarray(['src', 'src/**/*.test.ts', 'src/deep/*', 'tests', '*.ts', 'src/*.ts', 'src/old.js'], {
        minLength: 1,
      }),
      exclude: fc.subarray(['src/**/*.test.ts', 'src/deep', 'tests/*'], { minLength: 1, maxLength: 1 }),
    },
    { requiredKeys: ['include'] },
  ),
  fc.record({ files: fc.subarray(['vite.config.ts', 'src/page.ts'], { minLength: 1 }) }),
);

const configs = fc.array(
  fc.record({
    members,
    allowJs: fc.boolean(),
    /** What it takes from others first, and says itself after. */
    base: fc.boolean(),
    /** To later ones, by how much later, so that some are not there. */
    references: fc.array(fc.integer({ min: 1, max: 4 }), { maxLength: 3 }),
    folder: fc.boolean(),
  }),
  { minLength: 1, maxLength: 5 },
);

export interface Referring {
  files: Files;
  /** Whether the last one refers back to the first, which the compiler calls an error. */
  circle: boolean;
}

/**
 * Projects whose `tsconfig.json` refers to others, as the templates of Vite do. In each of them `@/target` stands
 * for another file.
 */
export const referring: fc.Arbitrary<Referring> = fc.tuple(configs, fc.nat(9)).map(([all, last]) => {
  const circle = last === 0;
  const placeOf = (at: number): string => {
    if (at === 0) return './tsconfig.json';
    return all[at]?.folder ? `./settings/part${at}/tsconfig.json` : `./tsconfig.part${at}.json`;
  };
  const files: Record<string, string> = {
    'base.json': JSON.stringify({ include: ['nothing'], files: ['nothing.ts'], references: [{ path: placeOf(1) }] }),
  };
  all.forEach(({ members, allowJs, base, references, folder }, at) => {
    const up = at > 0 && folder ? '../../' : './';
    const placed = Object.fromEntries(
      Object.entries(members).map(([key, paths]) => [key, (paths as string[]).map((path) => up + path)]),
    );
    const others = [...references.map((later) => at + later), ...(circle && at === all.length - 1 ? [0] : [])];
    files[placeOf(at).slice(2)] = JSON.stringify({
      ...(base ? { extends: `${up}base.json` } : {}),
      ...placed,
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        moduleDetection: 'force',
        target: 'es2022',
        noLib: true,
        types: [],
        noEmit: true,
        allowJs,
        paths: { '@/*': [`${up}${TARGETS[at]}/*`] },
      },
      ...(others.length || at === 0
        ? {
            references: others.map((to) => ({
              // A folder stands for the tsconfig.json in it.
              path:
                up +
                placeOf(to)
                  .slice(2)
                  .replace(to % 2 ? /\/tsconfig\.json$/ : /$^/, ''),
            })),
          }
        : {}),
    });
  });
  for (const target of TARGETS) files[`${target}/target.ts`] = 'export const target = 1;\n';
  for (const user of USERS) files[user] = "import { target } from '@/target';\nexport const used = target;\n";
  return { files, circle };
});
