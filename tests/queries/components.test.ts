/** Uses in `.vue`, `.svelte` and `.astro` files, against a TypeScript file with the same code on the same lines. */
import fc from 'fast-check';
import { expect, test } from 'vitest';
import { map } from '../../src/queries/map/map.js';
import { componentRefs, refs } from '../../src/queries/navigation/refs.js';
import { trace } from '../../src/queries/navigation/trace.js';
import { getDefinitionsForFile } from '../../src/symbols/definition-catalog.js';
import { nothingFits } from '../../src/symbols/symbol-lookup.js';
import { tsconfig, withProject, type Files } from '../support/project.js';
import { RUNS } from '../support/runs.js';

const APPS = ['web', 'admin'] as const;
const NAMES = ['load', 'save', 'items', 'Row'] as const;
type Name = (typeof NAMES)[number];

const DECLARED: Readonly<Record<Name, string>> = {
  load: 'export function load(): number { return 1; }',
  save: 'export const save = (): number => 2;',
  items: 'export const items: number[] = [];',
  Row: 'export interface Row { id: number }',
};
const MODULES = ['data', 'other', 'deep/index'] as const;

/** The same folder, said in the ways that settings allow. */
const WAYS = {
  relative: '../lib/',
  at: '@/lib/',
  tilde: '~/lib/',
  dollar: '$lib/',
  named: '@lib/',
} as const;
const PATHS = { '@/*': ['./src/*'], '~/*': ['./src/*'], '$lib/*': ['./src/lib/*'], '@lib/*': ['./src/lib/*'] };

interface Import {
  from: (typeof MODULES)[number] | 'all';
  way: keyof typeof WAYS;
  name: Name;
  form: 'named' | 'renamed' | 'default' | 'whole';
  isBroken: boolean;
}

const imports = fc.array(
  fc.record<Import>({
    from: fc.constantFrom(...MODULES, 'all'),
    way: fc.constantFrom(...(Object.keys(WAYS) as (keyof typeof WAYS)[])),
    name: fc.constantFrom(...NAMES),
    form: fc.constantFrom('named', 'renamed', 'default', 'whole'),
    isBroken: fc.boolean(),
  }),
  { maxLength: 5 },
);
const component = fc.record({
  app: fc.constantFrom(...APPS),
  ending: fc.constantFrom('vue', 'svelte', 'astro'),
  imports,
  isMarkupFirst: fc.boolean(),
});
const programs = fc.record({
  has: fc.record(
    Object.fromEntries(
      APPS.flatMap((app) => MODULES.map((module) => [`${app}/${module}`, fc.subarray([...NAMES, 'default'] as const)])),
    ),
  ),
  components: fc.array(component, { minLength: 1, maxLength: 4 }),
});
type Program = typeof programs extends fc.Arbitrary<infer T> ? T : never;

/** One line of a component, and the line of TypeScript that means the same. */
type Line = readonly [component: string, twin: string];
const same = (line: string): Line => [line, line];

/** The import and the lines that use it. Each has a name of its own, so that none hides another. */
function linesOf(
  { from, way, name, form, isBroken }: Import,
  index: number,
  bind: (code: string) => string,
): { script: Line[]; markup: Line[] } {
  const path = `'${WAYS[way]}${from.replace(/\/index$/, index % 2 ? '/index' : '')}'`;
  const local = form === 'named' ? name : `own${index}`;
  const type = name === 'Row' && form !== 'default' && form !== 'whole' ? 'type ' : '';
  const clause = { named: name, renamed: `${name} as ${local}`, default: local, whole: `* as ${local}` }[form];
  const inBraces = form === 'named' || form === 'renamed';
  const statement = !inBraces
    ? [`import ${clause} from ${path};`]
    : isBroken
      ? ['import {', `  ${type}${clause},`, `} from ${path};`]
      : [index % 3 ? `import { ${type}${clause} } from ${path}` : `import ${type}{ ${clause} } from ${path};`];
  const used = form === 'whole' ? `${local}.${name}` : local;
  const isType = name === 'Row' && form !== 'default';
  return {
    script: [
      ...statement.map(same),
      ...(isType
        ? [same(`let row${index}: ${used} | undefined;`)]
        : [
            same(`void [...[${used}], ${used}];`),
            same(`void ({ ${name}: 1 }).${name};`),
            same(`// ${used} says nothing`),
          ]),
    ],
    markup: isType
      ? []
      : [
          [`  <p>{{ ${used} }}</p>`, `void ${used};`],
          [`  <p title="${name}" ${bind(used)}>a > ${name}</p>`, `void ${used};`],
          [`  <p class="${name}-center" ${name}="x" @click="$emit('${name}')">${name}-1</p>`, ''],
        ],
  };
}

const lineUp = (lines: readonly Line[], side: 0 | 1): string => `${lines.map((line) => line[side]).join('\n')}\n`;

function filesOf({ has, components }: Program): Files {
  const files: Record<string, string> = {};
  for (const app of APPS) {
    files[`${app}/package.json`] = JSON.stringify({ name: app, type: 'module' });
    files[`${app}/tsconfig.json`] = JSON.stringify({ ...JSON.parse(tsconfig({ paths: PATHS })), include: ['src'] });
    files[`${app}/src/lib/all.ts`] = "export * from './data';\n";
    // An alias leads to neither of these.
    files[`${app}/src/data.ts`] = files[`${app}/src/views/lib/data.ts`] = `${Object.values(DECLARED).join('\n')}\n`;
    for (const module of MODULES)
      files[`${app}/src/lib/${module}.ts`] = [
        ...has[`${app}/${module}`]!.map((name) =>
          name === 'default' ? 'export default function start(): void {}' : DECLARED[name],
        ),
        'export {};\n',
      ].join('\n');
  }
  components.forEach(({ app, ending, imports: wanted, isMarkupFirst }, index) => {
    const isOnce = (one: Import): boolean =>
      one.form !== 'named' || wanted.find(({ form, name }) => form === 'named' && name === one.name) === one;
    const bind = (code: string): string => (ending === 'vue' ? `:id="${code}"` : `id={${code}}`);
    const parts = wanted.filter(isOnce).map((one, at) => linesOf(one, at, bind));
    const script: Line[] = [['<script lang="ts">', ''], ...parts.flatMap((part) => part.script), ['</script>', '']];
    const markup: Line[] = [['<template>', ''], ...parts.flatMap((part) => part.markup), ['</template>', '']];
    const lines = isMarkupFirst ? [...markup, ...script] : [...script, ...markup];
    files[`${app}/src/views/View${index}.${ending}`] = lineUp(lines, 0);
    files[`${app}/src/views/View${index}.twin.ts`] = `${lineUp(lines, 1)}export {};\n`;
  });
  return files;
}

const twinOf = (file: string): string => file.replace(/\.(?:vue|svelte|astro)$/, '.twin.ts');

test('a component uses what the same code in TypeScript does', async () => {
  await fc.assert(
    fc.asyncProperty(programs, (program) =>
      withProject(filesOf(program), (db) => {
        for (const app of APPS)
          for (const module of MODULES) {
            const file = `${app}/src/lib/${module}.ts`;
            const users = new Set<string>();
            for (const { symbol, exported, leaf } of getDefinitionsForFile(db, file)) {
              if (!exported) continue;
              const place = ({ relativePath, line }: { relativePath: string; line: number }): string =>
                `${twinOf(relativePath)}:${line + 1}`;
              const wanted = refs(db, symbol).filter(({ relativePath }) => relativePath.endsWith('.twin.ts'));
              const found = componentRefs(db, symbol);
              expect(found.map(place).sort(), `${file} ${leaf}`).toEqual(wanted.map(place).sort());
              const above = trace(db, symbol)!.components.flatMap(({ uses }) => uses.map((use) => use.file));
              expect([...new Set(above)].sort()).toEqual([...new Set(found.map((use) => use.relativePath))].sort());
              above.forEach((user) => users.add(user));
            }
            const known = map(db, file);
            const listed = known.kind === 'file' ? known.importedBy : [];
            expect(listed.filter(({ relation }) => relation === 'component').map((one) => one.file)).toEqual(
              [...users].sort(),
            );
          }
      }),
    ),
    { numRuns: RUNS },
  );
});

/** What a component of Nuxt does with a name that it does not import. */
const WITHOUT_IMPORT = {
  calls: ['const one = useCart();', true],
  reads: ['const one = 1;\nvoid (useCart && one);', true],
  declares: ['function useCart() {}\nuseCart();', false],
  takes: ['const { useCart } = other;\nuseCart();', false],
  imports: ["import { useCart } from 'cart-shop';\nuseCart();", false],
  mentions: ["const one = 'useCart';\n// useCart()", false],
} as const;

test('components of Nuxt use exports without an import', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom(...(Object.keys(WITHOUT_IMPORT) as (keyof typeof WITHOUT_IMPORT)[])), { maxLength: 6 }),
      fc.boolean(),
      (kinds, isNuxt) =>
        withProject(
          {
            'package.json': JSON.stringify({ name: 'shop', devDependencies: isNuxt ? { nuxt: '4.0.0' } : {} }),
            'app/composables/cart.ts': 'export const useCart = (): number => 1;\n',
            ...Object.fromEntries(
              kinds.map((kind, index) => [
                `app/pages/page${index}.vue`,
                `<script setup lang="ts">\n${WITHOUT_IMPORT[kind][0]}\n</script>\n`,
              ]),
            ),
          },
          (db) => {
            const users = componentRefs(db, 'useCart').map(({ relativePath }) => relativePath);
            const wanted = kinds.flatMap((kind, index) =>
              isNuxt && WITHOUT_IMPORT[kind][1] ? [`app/pages/page${index}.vue`] : [],
            );
            expect([...new Set(users)]).toEqual(wanted);
            for (const place of ['page.vue', 'app/pages/page0.vue:2'])
              expect(nothingFits(db, place)).toMatch(/^The code of components like '[^:]*' is not read/);
          },
        ),
    ),
    { numRuns: RUNS },
  );
});
