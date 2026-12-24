import fc from 'fast-check';
import type { Files } from './project.js';

/**
 * Random files that hand the same few names to each other in every way there is, in circles as well. Many names lead
 * nowhere, and some come from two sides.
 */
export interface PassedOn {
  [fc.toStringMethod]: () => string;
  files: Files;
}

const VALUES = ['alpha', 'beta', 'gamma'];
const TYPES = ['Shape', 'Color'];
const NAMES = [...VALUES, ...TYPES];

/** One statement of a file. `own` and `other` are the names it exports and asks for. */
interface Step {
  way: number;
  own: string;
  other: string;
  from: number;
  typed: boolean;
}

interface Plan {
  modern: Step[][];
  common: Step[][];
  uses: { file: number; name: string; way: number }[];
}

const steps = (ways: number, maxLength: number): fc.Arbitrary<Step[]> =>
  fc.array(
    fc.record({
      way: fc.nat(ways - 1),
      own: fc.constantFrom(...NAMES),
      other: fc.constantFrom(...NAMES),
      from: fc.nat(20),
      typed: fc.boolean(),
    }),
    { maxLength },
  );

/** Collects a file, where no name is exported or bound twice. */
class Page {
  readonly lines: string[] = [];
  readonly taken = new Set<string>();
  private count = 0;

  /** Writes a line that exports `name`, unless another one does. */
  exports(name: string, ...lines: string[]): void {
    if (this.taken.has(name)) return;
    this.taken.add(name);
    this.lines.push(...lines);
  }

  fresh(): string {
    this.count += 1;
    return `own${this.count}`;
  }

  get text(): string {
    return `${this.lines.join('\n')}\n`;
  }
}

const isType = (name: string): boolean => TYPES.includes(name);

const MODERN: readonly ((page: Page, step: Step, from: string) => void)[] = [
  (page, { own }) => {
    page.exports(own, isType(own) ? `export interface ${own} { ${own}: 1 }` : `export const ${own} = { ${own}: 1 };`);
  },
  (page, { own }) => {
    const name = page.fresh();
    page.exports(
      own,
      isType(own) ? `type ${name} = { ${own}: 2 };` : `function ${name}(): void {}`,
      `export { ${name} as ${own} };`,
    );
  },
  (page, { own, typed }, from) => {
    page.exports(own, `export ${typed && isType(own) ? 'type ' : ''}{ ${own} } from '${from}';`);
  },
  (page, { own, other }, from) => {
    page.exports(own, `export { ${other}${other === own ? '' : ` as ${own}`} } from '${from}';`);
  },
  (page, _, from) => {
    page.lines.push(`export * from '${from}';`);
  },
  (page, { typed }, from) => {
    page.lines.push(`export ${typed ? 'type ' : ''}* from '${from}';`);
  },
  (page, { own }, from) => {
    page.exports(own, `export * as ${own} from '${from}';`);
  },
  (page, { own, other }, from) => {
    const name = page.fresh();
    page.exports(own, `import { ${other} as ${name} } from '${from}';`, `export { ${name} as ${own} };`);
  },
  (page, { own }, from) => {
    const name = page.fresh();
    page.exports(own, `import * as ${name} from '${from}';`, `export { ${name} as ${own} };`);
  },
  (page, { own, other }, from) => {
    const name = page.fresh();
    page.exports(own, `import * as ${name} from '${from}';`, `export import ${own} = ${name}.${other};`);
  },
  (page, { other }, from) => {
    page.exports('default', `export { ${other} as default } from '${from}';`);
  },
  (page, { own }, from) => {
    page.exports(own, `export { default as ${own} } from '${from}';`);
  },
  (page, { own }, from) => {
    const name = page.fresh();
    page.exports(
      'default',
      `import ${name}, { ${own} as ${name}b } from '${from}';`,
      `export default ${name}b;`,
      `${name};`,
    );
  },
];

const COMMON: readonly ((page: Page, step: Step, from: string) => void)[] = [
  (page, { own }) => {
    page.exports(own, `exports.${own} = function () {};`);
  },
  (page, { own, other }, from) => {
    page.exports(own, `exports.${own} = require('${from}').${other};`);
  },
  (page, { own, other }, from) => {
    const name = page.fresh();
    page.exports(own, `const { ${other}: ${name} } = require('${from}');`, `exports.${own} = ${name};`);
  },
  (page, { own }, from) => {
    const name = page.fresh();
    page.exports(own, `const ${name} = require('${from}');`, `module.exports.${own} = ${name};`);
  },
];

const USES: readonly ((name: string, from: string, at: number) => string)[] = [
  (name, from, at) => `import { ${name} as used${at} } from '${from}';`,
  (name, from, at) => `import * as used${at} from '${from}';\nexport type Of${at} = typeof used${at}.${name};`,
  (name, from, at) => `import * as used${at} from '${from}';\nused${at}.${name};`,
  (name, from, at) => `export type Of${at} = import('${from}').${name};`,
  (name, from, at) => `import used${at} from '${from}';\nused${at}.${name};`,
  (name, from, at) =>
    `export async function used${at}() {\n  const { ${name} } = await import('${from}');\n  return ${name};\n}`,
];

const plans: fc.Arbitrary<Plan> = fc.record({
  modern: fc.array(steps(MODERN.length, 7), { minLength: 1, maxLength: 9 }),
  common: fc.array(steps(COMMON.length, 4), { maxLength: 3 }),
  uses: fc.array(fc.record({ file: fc.nat(20), name: fc.constantFrom(...NAMES), way: fc.nat(USES.length - 1) }), {
    minLength: 1,
    maxLength: 24,
  }),
});

export const passedOn: fc.Arbitrary<PassedOn> = plans.map(({ modern, common, uses }) => {
  const files: Record<string, string> = {};
  const all = [...modern.map((_, at) => `file${at}`), ...common.map((_, at) => `old${at}`)];
  const write = (plan: Step[], ways: typeof MODERN, among: readonly string[]): string => {
    const page = new Page();
    for (const step of plan) ways[step.way]!(page, step, `./${among[step.from % among.length]}`);
    return page.text;
  };
  modern.forEach((plan, at) => {
    files[`src/file${at}.ts`] = `${write(plan, MODERN, all)}export {};\n`;
  });
  const old = common.map((_, at) => `old${at}`);
  common.forEach((plan, at) => {
    files[`src/old${at}.js`] = `'use strict';\nexports.old = ${at};\n${write(plan, COMMON, old)}`;
  });
  files['src/main.ts'] = uses
    .map(({ file, name, way }, at) => `${USES[way]!(name, `./${all[file % all.length]}`, at)}\n`)
    .join('');
  return {
    files,
    [fc.toStringMethod]: () =>
      Object.entries(files)
        .map(([path, text]) => `\n// ${path}\n${text}`)
        .join(''),
  };
});
