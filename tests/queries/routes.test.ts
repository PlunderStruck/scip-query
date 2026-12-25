import fc from 'fast-check';
import { expect, test } from 'vitest';
import { trace } from '../../src/queries/navigation/trace.js';
import { placeNotice } from '../../src/runtime/query-commands/symbol-resolution.js';
import { handedUnder } from '../../src/symbols/place-lookup.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

const METHODS = ['get', 'post', 'delete'];
const PREFIXES = ['members', 'teams', 'orders', 'user-groups'];
const WORDS = ['list', 'pay', 'roles'];

const part = fc.oneof(
  fc.constantFrom(...WORDS),
  fc.constantFrom(...WORDS).map((word) => `:${word}`),
);
/** At most one of two routes of a group fits a request, or both do because one says less, as `:id` does next to `list`. */
const shapeOf = (method: string, parts: readonly string[]): string =>
  `${method} ${parts.map((one) => one.replace(/^:.*/, ':')).join('/')}`;
const group = fc.record({
  prefix: fc.constantFrom(...PREFIXES),
  /**
   * How the project says what the paths of a group begin with. `mounted` ones only have a file of that name, and
   * `foreign` ones a constant of a package that is not there.
   */
  written: fc.constantFrom('text', 'slash', 'enum', 'table', 'name', 'object', 'foreign', 'mounted'),
  /** Another decorator of the class, before the one with the path. */
  isTagged: fc.boolean(),
  routes: fc.uniqueArray(
    fc.record({
      method: fc.constantFrom(...METHODS),
      parts: fc.array(part, { maxLength: 3 }),
      hasSlash: fc.boolean(),
    }),
    { minLength: 1, maxLength: 5, selector: ({ method, parts }) => shapeOf(method, parts) },
  ),
});
const groups = fc.uniqueArray(group, { minLength: 1, maxLength: 4, selector: ({ prefix }) => prefix });

const capital = (text: string): string => text.replace(/(?:^|-)(\w)/g, (_, first: string) => first.toUpperCase());

test('a request finds what answers it, whether its path is in one place or begins above the class or in another file', async () => {
  await fc.assert(
    fc.asyncProperty(groups, fc.constantFrom('', '/api', 'https://pay.dev/api/v1'), async (all, before) => {
      const names: string[] = [];
      const files: Record<string, string> = {
        'src/nest.ts': ['Tag', 'Controller', ...METHODS.map(capital)]
          .map((name) => `export const ${name} = (_?: unknown): any => () => {};\n`)
          .join(''),
        'src/paths.ts': `export enum Paths {\n${all.map(({ prefix }) => `  ${capital(prefix)} = '${prefix}',\n`).join('')}}\nexport const TABLE = {\n${all.map(({ prefix }) => `  ${capital(prefix)}: '${prefix}',\n`).join('')}} as const;\n${all.map(({ prefix }) => `export const ${capital(prefix)}Path = '/${prefix}';\n`).join('')}`,
        // Asks for all of them and answers none.
        'src/client.ts': `import { api, options } from 'client';\nexport function ask() {\n${all
          .map(({ prefix }) => `  api.get('${before}/${prefix}', options);\n`)
          .join('')}}\n`,
      };
      const known = all.flatMap(({ prefix, written, isTagged, routes }) => {
        const own = routes.map(({ method, parts, hasSlash }) => {
          const name = `work${names.length}`;
          names.push(name);
          return {
            prefix,
            method,
            parts,
            name,
            text: `${hasSlash || written === 'mounted' ? '/' : ''}${parts.join('/')}`,
          };
        });
        const work = own.map(({ name }) => `function ${name}() {}\n`).join('');
        const name = capital(prefix);
        const key = {
          text: `'${prefix}'`,
          slash: `'/${prefix}'`,
          enum: `Paths.${name}`,
          table: `TABLE.${name}`,
          name: `${name}Path`,
          object: `{ version: '1', path: '${prefix}' }`,
          foreign: `Foreign.${name}`,
        };
        files[`src/${prefix}.ts`] =
          written === 'mounted'
            ? `import { router } from 'server';\n${work}${own.map(({ method, text, name }) => `router.${method}('${text}', () => ${name}());\n`).join('')}`
            : `import { Controller, Tag, ${METHODS.map(capital).join(', ')} } from './nest';\nimport { Foreign } from 'elsewhere';\nimport { Paths, TABLE, ${name}Path } from './paths';\n${work}${isTagged ? "@Tag('list')\n" : ''}@Controller(${key[written as keyof typeof key]})\nexport class ${name} {\n${own.map(({ method, text, name }, at) => `  @${capital(method)}(${text === '' ? '' : `'${text}'`})\n  m${at}() {\n    ${name}();\n  }\n`).join('')}}\n`;
        return own;
      });
      await withProject(files, (db) => {
        for (const { prefix, method, parts } of known) {
          const path = [prefix, ...parts.map((one) => (one.startsWith(':') ? '7' : one))].join('/');
          const asked = path.split('/').slice(1);
          const isFit = (one: (typeof known)[number]): boolean =>
            one.prefix === prefix &&
            one.parts.length === asked.length &&
            one.parts.every((own, at) => own.startsWith(':') || own === asked[at]);
          const fixed = (one: (typeof known)[number]): number => one.parts.filter((own) => !own.startsWith(':')).length;
          const best = (those: typeof known): string[] =>
            those.filter((one) => fixed(one) === Math.max(...those.map(fixed))).map(({ name }) => name);

          const url = `${before}/${path}`;
          const answering = (text: string): string[] =>
            handedUnder(db, text).map(({ place }) => {
              const callees = trace(db, `${place.file}:${place.startLine + 1}`)!.callees.map(({ name }) => name);
              return callees.find((name) => name.startsWith('work'))!.replace('()', '');
            });
          expect(answering(`${method.toUpperCase()} ${url}`).sort()).toEqual(
            best(known.filter((one) => one.method === method && isFit(one))).sort(),
          );
          // The text of a class is a name for all that it answers.
          const isOfClass = all.some(
            (one) => (one.written === 'slash' || one.written === 'name') && url === `/${one.prefix}`,
          );
          if (isOfClass) continue;
          expect(answering(url).sort()).toEqual(best(known.filter(isFit)).sort());
          // The one that is shown and those that are named besides it.
          const shown = trace(db, url)!;
          const [notice = ''] = placeNotice(db, url, shown);
          const others = handedUnder(db, url).slice(1);
          expect(notice.match(/ \(src\/[^)]*, @?[\w.]+\)| \(src\/[^)]*:\d+\)/g) ?? []).toHaveLength(others.length);
          for (const { place } of [...others])
            expect(notice).toContain(`${place.name} (${place.file}:${place.startLine + 1}`);
        }
      });
    }),
    { numRuns: RUNS },
  );
});
