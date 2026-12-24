import fc from 'fast-check';
import { expect, test } from 'vitest';
import { code } from '../../src/queries/navigation/code.js';
import { trace } from '../../src/queries/navigation/trace.js';
import { nearestNames, resolveSymbol } from '../../src/symbols/symbol-lookup.js';
import { withProject } from '../support/project.js';
import { RUNS } from '../support/runs.js';

/** Functions have these names too, and must not be taken for a route. */
const WORDS = ['pay', 'users', 'id', 'list'];
const METHODS = ['get', 'post', 'delete'];
/** What a route hands on: code, a function by its name, and something that nobody can tell what it is. */
const HANDLERS = ['() => pay()', 'users', 'list, loaded.users.id'];

const part = fc.oneof(
  fc.constantFrom(...WORDS),
  fc.constantFrom(...WORDS).map((word) => `:${word}`),
);
const routes = fc.uniqueArray(
  fc.record({
    method: fc.constantFrom(...METHODS),
    parts: fc.array(part, { minLength: 1, maxLength: 4 }),
    handler: fc.constantFrom(...HANDLERS),
    /** Written over several lines. */
    isLong: fc.boolean(),
  }),
  { minLength: 1, maxLength: 8, selector: ({ method, parts }) => `${method} ${parts.join('/')}` },
);

test('a text such as a route finds the calls that hand something on under it, and one like it the nearest of them', async () => {
  await fc.assert(
    fc.asyncProperty(routes, fc.array(fc.constantFrom(...WORDS), { maxLength: 2 }), async (all, before) => {
      const lines = [
        "import { router, loaded } from 'server';",
        "import { list, pay, users } from './handlers';",
        'export function start() {',
      ];
      const written = all.map(({ method, parts, handler, isLong }) => {
        const key = `/${parts.join('/')}`;
        const line = lines.length;
        const text = isLong
          ? `  router.${method}(\n    '${key}',\n    ${handler},\n  );`
          : `  router.${method}('${key}', ${handler});`;
        lines.push(...text.split('\n'));
        return { method, key, parts, handler, name: `router.${method}('${key}')`, lines: [line, lines.length - 1] };
      });
      const files = {
        'src/routes.ts': `${lines.join('\n')}\n}\nstart();\n`,
        'src/handlers.ts': WORDS.map((word) => `export function ${word}() {}\n`).join(''),
      };
      await withProject(files, (db) => {
        for (const { method, key, handler, name, lines: around } of written) {
          for (const asked of [name, `${method}('${key}')`, `${method}("${key}")`]) {
            const [source] = code(db, [asked]).sources;
            expect([source!.name, source!.file]).toEqual([name, 'src/routes.ts']);
            expect(source!.source).toContain(handler);
            expect(source!.startLine).toBeGreaterThanOrEqual(around[0]!);
            expect(source!.endLine).toBeLessThanOrEqual(around[1]!);
          }
          const { callers, callees } = trace(db, name)!;
          expect(callers.map((one) => one.name)).toEqual(['start()']);
          expect(callees.map((one) => one.name)).toEqual([{ '(': 'pay()', u: 'users()', l: 'list()' }[handler[0]!]]);
          const fitting = written.filter((one) => one.key === key).map((one) => one.name);
          expect(fitting).toContain(code(db, [key]).sources[0]!.name);
          for (const asked of [name, key]) expect(resolveSymbol(db, asked).match).toBeNull();
        }

        // A URL with something in place of `:id`, below another path.
        const { parts } = written[0]!;
        const url = `https://pay.dev/${[...before, ...parts.map((one) => (one.startsWith(':') ? '7' : one))].join('/')}`;
        const asked = new URL(url).pathname.split('/').slice(1);
        const fits = (pattern: readonly string[]): boolean =>
          pattern.length <= asked.length &&
          pattern.every((one, at) => one.startsWith(':') || one === asked[asked.length - pattern.length + at]);
        const fixed = (pattern: readonly string[]): number => pattern.filter((one) => !one.startsWith(':')).length;
        const whole = written.filter((one) => fits(one.parts) && fixed(one.parts) > 0);
        if (whole.length === 0) return;
        const most = Math.max(...whole.map((one) => fixed(one.parts)));
        const [first, ...others] = nearestNames(db, url);
        const named = (suggestion: string) =>
          written.find(({ name }) => suggestion.startsWith(`${name} (src/routes.ts:`))!;
        expect(fixed(named(first!).parts)).toBe(most);
        for (const one of [first!, ...others]) expect(whole).toContain(named(one));
      });
    }),
    { numRuns: RUNS },
  );
});
