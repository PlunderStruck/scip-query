import fc from 'fast-check';

/** Statements of a random function, whose complexity follows from how they are nested. */
export type Statement =
  | { kind: 'add'; value: number }
  | { kind: 'call'; value: number }
  | { kind: 'choose'; test: Test }
  | { kind: 'if'; branches: Branch[]; otherwise: Statement[] | null }
  | { kind: 'loop'; form: 'of' | 'count' | 'while' | 'do'; body: Statement[] }
  | { kind: 'switch'; cases: Statement[][] }
  | { kind: 'try'; body: Statement[]; handler: Statement[] };

interface Branch {
  test: Test;
  body: Statement[];
}

/** Comparisons joined by one operator after the other. */
type Test = { first: number; rest: { operator: '&&' | '||'; value: number }[] };

/** Names the function declares itself. */
export interface OwnNames {
  input: string;
  total: string;
}

const number = fc.nat(99);
const test: fc.Arbitrary<Test> = fc.record({
  first: number,
  rest: fc.array(fc.record({ operator: fc.constantFrom('&&' as const, '||' as const), value: number }), {
    maxLength: 3,
  }),
});

const { body } = fc.letrec<{ body: Statement[]; statement: Statement }>((tie) => ({
  body: fc.array(tie('statement'), { minLength: 1, maxLength: 4, depthIdentifier: 'body' }),
  statement: fc.oneof(
    { depthSize: 'small', maxDepth: 4, depthIdentifier: 'body', withCrossShrink: true },
    fc.record({ kind: fc.constant('add' as const), value: number }),
    fc.record({ kind: fc.constant('call' as const), value: number }),
    fc.record({ kind: fc.constant('choose' as const), test }),
    fc.record({
      kind: fc.constant('if' as const),
      branches: fc.array(fc.record({ test, body: tie('body') }), { minLength: 1, maxLength: 3 }),
      otherwise: fc.option(tie('body')),
    }),
    fc.record({
      kind: fc.constant('loop' as const),
      form: fc.constantFrom('of' as const, 'count' as const, 'while' as const, 'do' as const),
      body: tie('body'),
    }),
    fc.record({ kind: fc.constant('switch' as const), cases: fc.array(tie('body'), { minLength: 1, maxLength: 3 }) }),
    fc.record({ kind: fc.constant('try' as const), body: tie('body'), handler: tie('body') }),
  ),
}));

export const bodies: fc.Arbitrary<Statement[]> = body;

export interface Complexity {
  cyclomatic: number;
  cognitive: number;
}

/** What McCabe's and SonarSource's rules give for a function with this body. */
export function complexityOf(statements: readonly Statement[]): Complexity {
  const sum = { cyclomatic: 1, cognitive: 0 };
  const count = (cyclomatic: number, cognitive: number): void => {
    sum.cyclomatic += cyclomatic;
    sum.cognitive += cognitive;
  };
  const countTest = ({ rest }: Test): void => {
    count(rest.length, 0);
    // `&&` binds stronger, so between two `||` each run of `&&` is a sequence of its own.
    const operators = rest.map(({ operator }) => operator);
    const runs = operators.join(' ').split('||');
    count(0, runs.filter((run) => run.includes('&&')).length + (operators.includes('||') ? 1 : 0));
  };
  const visit = (body: readonly Statement[], depth: number): void => {
    for (const statement of body)
      switch (statement.kind) {
        case 'choose':
          count(1, depth + 1);
          countTest(statement.test);
          break;
        case 'if':
          statement.branches.forEach((branch, at) => {
            count(1, at === 0 ? depth + 1 : 1);
            countTest(branch.test);
            visit(branch.body, depth + 1);
          });
          if (statement.otherwise) {
            count(0, 1);
            visit(statement.otherwise, depth + 1);
          }
          break;
        case 'loop':
          count(1, depth + 1);
          visit(statement.body, depth + 1);
          break;
        case 'switch':
          count(statement.cases.length, depth + 1);
          for (const one of statement.cases) visit(one, depth + 1);
          break;
        case 'try':
          count(1, depth + 1);
          visit(statement.body, depth);
          visit(statement.handler, depth + 1);
          break;
      }
  };
  visit(statements, 0);
  return sum;
}

/** The function as text. Layout and own names are free, everything else follows from the statements. */
export function written(
  name: string,
  statements: readonly Statement[],
  { input, total }: OwnNames = { input: 'input', total: 'total' },
  { indent = '  ', comments = false }: { indent?: string; comments?: boolean } = {},
): string {
  const lines: string[] = [];
  const add = (depth: number, line: string): void => {
    if (comments) lines.push(`${indent.repeat(depth)}// step ${lines.length}`);
    lines.push(indent.repeat(depth) + line);
  };
  const testText = ({ first, rest }: Test): string =>
    [`${input} > ${first}`, ...rest.map(({ operator, value }) => `${operator} ${total} < ${value}`)].join(' ');
  const visit = (body: readonly Statement[], depth: number): void => {
    for (const statement of body)
      switch (statement.kind) {
        case 'add':
          add(depth, `${total} += ${statement.value};`);
          break;
        case 'call':
          add(depth, `Math.max(${total}, ${statement.value});`);
          break;
        case 'choose':
          add(depth, `${total} = ${testText(statement.test)} ? 1 : ${input};`);
          break;
        case 'if':
          statement.branches.forEach((branch, at) => {
            add(depth, `${at === 0 ? '' : '} else '}if (${testText(branch.test)}) {`);
            visit(branch.body, depth + 1);
          });
          if (statement.otherwise) {
            add(depth, '} else {');
            visit(statement.otherwise, depth + 1);
          }
          add(depth, '}');
          break;
        case 'loop': {
          const heads = {
            of: 'for (const _ of [1, 2]) {',
            count: `for (let at = 0; at < ${input}; at++) {`,
            while: `while (${total} < 9) {`,
            do: 'do {',
          };
          add(depth, heads[statement.form]);
          visit(statement.body, depth + 1);
          add(depth, statement.form === 'do' ? `} while (${total} < 9);` : '}');
          break;
        }
        case 'switch':
          add(depth, `switch (${input}) {`);
          statement.cases.forEach((one, at) => {
            add(depth + 1, `case ${at}:`);
            visit(one, depth + 2);
            add(depth + 2, 'break;');
          });
          add(depth, '}');
          break;
        case 'try':
          add(depth, 'try {');
          visit(statement.body, depth + 1);
          add(depth, '} catch {');
          visit(statement.handler, depth + 1);
          add(depth, '}');
          break;
      }
  };
  add(0, `export function ${name}(${input}: number): number {`);
  add(1, `let ${total} = 0;`);
  visit(statements, 1);
  add(1, `return ${total};`);
  add(0, '}');
  return lines.join('\n');
}
