/** Programs whose functions reach each other through the properties of objects, and what leads where in them. */
import fc from 'fast-check';
import type { Files } from './project.js';

const PROPERTIES = ['p0', 'p1', 'p2'] as const;
type Property = (typeof PROPERTIES)[number];

/** What is put into a property. `property`: what another one of the function around holds. */
type Value =
  | { kind: 'named' | 'arrow' | 'method' | 'wrapped'; fn: number }
  | { kind: 'either'; fn: number; other: number }
  | { kind: 'property'; property: Property };

type Entries = Partial<Record<Property, Value>>;

type CallStyle = 'direct' | 'taken' | 'renamed' | 'held' | 'applied';

type Statement =
  | { kind: 'call'; fn: number }
  | { kind: 'property'; property: Property; style: CallStyle }
  | { kind: 'table'; table: number; property: Property }
  | { kind: 'hand'; fn: number; entries: Entries; style: 'inline' | 'variable' | 'assigned' };

interface Shape {
  functions: { shape: number; file: number; body: Statement[] }[];
  tables: { shape: number | null; entries: Entries }[];
}

export type Relationship = 'call' | 'possible-call' | 'use' | 'part';

export interface HandedProgram {
  files: Files;
  /** By the name that `trace` gives to a place. Code without a name of its own is `F1.p0@12`. */
  callers: ReadonlyMap<string, ReadonlyMap<string, Relationship>>;
  callees: ReadonlyMap<string, ReadonlyMap<string, Relationship>>;
  /** Of those that call a function by a property, who alone hands it to them, by `F1 < F2`. */
  handing: ReadonlyMap<string, ReadonlySet<string>>;
  /** The function or table around code without a name of its own, when people know the code by that. */
  around: ReadonlyMap<string, string>;
}

const FUNCTIONS = 5;
const SHAPES = 2;
const TABLES = 2;

const fnArb = fc.nat(FUNCTIONS - 1);
const propertyArb = fc.constantFrom(...PROPERTIES);
const handedArb: fc.Arbitrary<Value> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constantFrom('named', 'arrow', 'method', 'wrapped'), fn: fnArb }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('either'), fn: fnArb, other: fnArb }) },
);
const passedArb: fc.Arbitrary<Value> = fc.record({ kind: fc.constant('property'), property: propertyArb });
const entriesOf = (value: fc.Arbitrary<Value>): fc.Arbitrary<Entries> =>
  fc.record({ p0: value, p1: value, p2: value }, { requiredKeys: [] });

const statementArb: fc.Arbitrary<Statement> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('call'), fn: fnArb }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('property'),
      property: propertyArb,
      style: fc.constantFrom('direct', 'taken', 'renamed', 'held', 'applied'),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('table'), table: fc.nat(TABLES - 1), property: propertyArb }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('hand'),
      fn: fnArb,
      entries: entriesOf(fc.oneof({ weight: 5, arbitrary: handedArb }, { weight: 2, arbitrary: passedArb })),
      style: fc.constantFrom('inline', 'variable', 'assigned'),
    }),
  },
);

export const handedPrograms: fc.Arbitrary<HandedProgram> = fc
  .record<Shape>({
    functions: fc.array(
      fc.record({ shape: fc.nat(SHAPES - 1), file: fc.nat(1), body: fc.array(statementArb, { maxLength: 4 }) }),
      { minLength: FUNCTIONS, maxLength: FUNCTIONS },
    ),
    tables: fc.array(fc.record({ shape: fc.option(fc.nat(SHAPES - 1), { freq: 2 }), entries: entriesOf(handedArb) }), {
      minLength: TABLES,
      maxLength: TABLES,
    }),
  })
  .map((shape) => new Program(shape).result());

/** Something that runs, or a property that holds such things. */
interface Holder {
  /** Places and other properties put into it, with who does. */
  puts: { value: string; by: string }[];
  calledBy: Set<string>;
}

class Program {
  readonly #lines = new Map<string, string[]>([
    [
      'src/log.ts',
      [
        'export type Run = (n: number) => void;',
        'export const seen: string[] = [];',
        'const stack: string[] = [];',
        'export function enter(name: string): void {',
        '  seen.push(`${stack.at(-1)} > ${name}`);',
        '  stack.push(name);',
        '}',
        'export function leave(): void {',
        '  stack.pop();',
        '}',
        'export function wrapped(run: Run): Run {',
        '  return (n) => run(n);',
        '}',
        ...Array.from({ length: SHAPES }, (_, at) => [
          `export interface Shape${at} {`,
          '  p0?: Run;',
          '  p1?: (n: number) => void;',
          '  p2?(n: number): void;',
          '}',
        ]).flat(),
      ],
    ],
  ]);
  readonly #calls: { from: string; to: string }[] = [];
  readonly #names: { from: string; to: string }[] = [];
  readonly #holders = new Map<string, Holder>();
  /** Places in the code of others, which only run when a property is called. */
  readonly #code = new Map<string, string | null>();
  /** Methods of tables without a type, which go by the name of the table unless something calls them. */
  readonly #methods = new Map<string, { property: string; table: string }>();

  constructor(private readonly shape: Shape) {
    for (const file of [0, 1]) this.#writeFunctions(file);
    this.#writeTables();
  }

  #file(path: string): string[] {
    if (!this.#lines.has(path)) this.#lines.set(path, []);
    return this.#lines.get(path)!;
  }

  #holder(property: string): Holder {
    if (!this.#holders.has(property)) this.#holders.set(property, { puts: [], calledBy: new Set() });
    return this.#holders.get(property)!;
  }

  #writeFunctions(file: number): void {
    const lines = this.#file(`src/f${file}.ts`);
    const others = this.shape.functions.flatMap((one, at) => (one.file === file ? [] : [`F${at}`]));
    lines.push(`import { enter, leave, wrapped, type Shape0, type Shape1 } from './log';`);
    lines.push(`import { ${others.join(', ')} } from './f${1 - file}';`, `import { T0, T1 } from './tables';`);
    this.shape.functions.forEach((one, at) => {
      if (one.file !== file) return;
      const name = `F${at}`;
      lines.push(`export function ${name}(n: number, s: Shape${one.shape} = {}): void {`, '  if (n <= 0) return;');
      lines.push(`  enter('${name}');`);
      one.body.forEach((statement, index) => this.#writeStatement(lines, statement, name, `Shape${one.shape}`, index));
      lines.push('  leave();', '}');
    });
  }

  #writeStatement(lines: string[], statement: Statement, from: string, own: string, index: number): void {
    if (statement.kind === 'call') {
      lines.push(`    F${statement.fn}(n - 1);`);
      this.#calls.push({ from, to: `F${statement.fn}` });
      return;
    }
    if (statement.kind === 'property') {
      const { property, style } = statement;
      const held = `held${index}`;
      const text = {
        direct: [`s.${property}?.(n - 1);`],
        applied: [`s.${property}?.call(null, n - 1);`],
        taken: [`{`, `  const { ${property} } = s;`, `  ${property}?.(n - 1);`, `}`],
        renamed: [`const { ${property}: ${held} } = s;`, `if (${held}) ${held}(n - 1);`],
        held: [`const ${held} = s.${property};`, `${held}?.(n - 1);`],
      }[style];
      lines.push(...text.map((line) => `    ${line}`));
      this.#holder(`${own}.${property}`).calledBy.add(from);
      return;
    }
    if (statement.kind === 'table') {
      const { table, property } = statement;
      const { shape, entries } = this.shape.tables[table]!;
      if (shape === null && !entries[property]) return;
      lines.push(`    T${table}.${property}?.(n - 1);`);
      this.#holder(shape === null ? `T${table}.${property}` : `Shape${shape}.${property}`).calledBy.add(from);
      return;
    }
    const { fn, entries, style } = statement;
    const shape = `Shape${this.shape.functions[fn]!.shape}`;
    this.#calls.push({ from, to: `F${fn}` });
    if (style === 'inline') {
      lines.push(`    F${fn}(n - 1, {`);
      this.#writeEntries(lines, entries, { from, own, shape });
      lines.push('    });');
      return;
    }
    const held = `held${index}`;
    lines.push(`    const ${held}: ${shape} = {`);
    if (style === 'variable') this.#writeEntries(lines, entries, { from, own, shape });
    lines.push('    };');
    if (style === 'assigned') this.#writeEntries(lines, entries, { from, own, shape, into: held });
    lines.push(`    F${fn}(n - 1, ${held});`);
  }

  #writeTables(): void {
    const lines = this.#file('src/tables.ts');
    lines.push(`import { enter, leave, wrapped, type Shape0, type Shape1 } from './log';`);
    for (const file of [0, 1]) {
      const names = this.shape.functions.flatMap((one, at) => (one.file === file ? [`F${at}`] : []));
      lines.push(`import { ${names.join(', ')} } from './f${file}';`);
    }
    this.shape.tables.forEach(({ shape, entries }, at) => {
      const name = `T${at}`;
      const typed = shape === null ? null : `Shape${shape}`;
      lines.push(`export const ${name}${typed ? `: ${typed}` : ''} = {`);
      this.#writeEntries(lines, entries, { from: name, own: '', shape: typed ?? name });
      lines.push('};');
    });
  }

  #writeEntries(
    lines: string[],
    entries: Entries,
    { from, own, shape, into }: { from: string; own: string; shape: string; into?: string },
  ): void {
    const isTable = from.startsWith('T');
    for (const property of PROPERTIES) {
      const value = entries[property];
      if (!value) continue;
      const holder = this.#holder(`${shape}.${property}`);
      const start = into ? `    ${into}.${property} = ` : `      ${property}: `;
      const end = into ? ';' : ',';
      const put = (one: string): void => void holder.puts.push({ value: one, by: from });
      const name = (fn: number): string => {
        put(`F${fn}`);
        this.#names.push({ from, to: `F${fn}` });
        return `F${fn}`;
      };
      const parameter = shape === from ? '(n: number)' : '(n)';
      switch (value.kind) {
        case 'named':
          lines.push(`${start}${name(value.fn)}${end}`);
          break;
        case 'wrapped':
          put('wrapped');
          this.#calls.push({ from, to: 'wrapped' });
          lines.push(`${start}wrapped(${name(value.fn)})${end}`);
          break;
        case 'either':
          lines.push(`${start}${isTable ? 'Date.now()' : 'n'} > 1 ? ${name(value.fn)} : ${name(value.other)}${end}`);
          break;
        case 'property':
          holder.puts.push({ value: `${own}.${value.property}`, by: from });
          lines.push(`${start}s.${value.property}${end}`);
          break;
        case 'arrow':
        case 'method': {
          const code = `${from}.${property}@${lines.length + 1}`;
          const body = `{ enter('${code}'); F${value.fn}(n - 1); leave(); }`;
          const isMethod = value.kind === 'method' && !into;
          lines.push(isMethod ? `      ${property}${parameter} ${body},` : `${start}${parameter} => ${body}${end}`);
          put(code);
          this.#code.set(code, isTable ? null : from);
          if (isMethod && shape === from) this.#methods.set(code, { property: `${shape}.${property}`, table: from });
          this.#calls.push({ from: code, to: `F${value.fn}` });
        }
      }
    }
  }

  /** Every place that a property holds, also by way of others. */
  #heldBy(property: string, seen = new Set<string>()): Set<string> {
    if (seen.has(property)) return new Set();
    seen.add(property);
    const { puts } = this.#holder(property);
    return new Set(puts.flatMap(({ value }) => (this.#isProperty(value) ? [...this.#heldBy(value, seen)] : [value])));
  }

  #isProperty = (value: string): boolean => value.startsWith('Shape');

  result(): HandedProgram {
    const functions = [...this.shape.functions.map((_, at) => `F${at}`), 'wrapped'];
    const code = [...this.#code.keys()];
    const holders = [...this.#holders].map(([property, holder]) => ({ property, ...holder }));
    const known = (from: string): string => {
      const method = this.#methods.get(from);
      if (method && this.#holder(method.property).calledBy.size === 0) return method.table;
      return this.#code.get(from) ?? from;
    };
    const callers = new Map<string, Map<string, Relationship>>();
    const handing = new Map<string, Set<string>>();
    for (const target of [...functions, ...code]) {
      const found = new Map<string, Relationship>();
      callers.set(target, found);
      const add = (from: string, relationship: Relationship): void => {
        if (from !== target) addSurest(found, from, relationship);
      };
      for (const { from, to } of this.#calls) if (to === target) add(known(from), 'call');
      for (const { from, to } of this.#names) if (to === target) add(from, 'use');
      const direct = new Set(found.keys());
      const ways = new Map<string, (Set<string> | null)[]>();
      for (const { property, puts, calledBy } of holders) {
        if (!this.#heldBy(property).has(target)) continue;
        const isCertain = property.startsWith('T') && new Set(puts.map(({ value }) => value)).size === 1;
        const all = puts.filter(
          ({ value }) => value === target || (this.#isProperty(value) && this.#heldBy(value).has(target)),
        );
        for (const caller of calledBy) {
          add(caller, isCertain ? 'call' : 'possible-call');
          const into = all.filter(({ by }) => by !== caller);
          // Passing on what the property held is handing it over as well.
          const isHanded =
            into.length > 0 &&
            all.every(({ value }) => value === target || value === property) &&
            into.every(({ by }) => this.#calls.some(({ from, to }) => from === by && to === caller));
          ways.set(caller, [...(ways.get(caller) ?? []), isHanded ? new Set(into.map(({ by }) => by)) : null]);
        }
      }
      for (const [caller, all] of ways)
        if (!direct.has(caller) && all.every((one) => one !== null))
          handing.set(`${target} < ${caller}`, new Set(all.flatMap((one) => [...one!])));
      if (found.size === 0 && this.#code.has(target)) found.set(target.replace(/\..*/, ''), 'part');
    }
    return {
      files: Object.fromEntries([...this.#lines].map(([path, lines]) => [path, `${lines.join('\n')}\n`])),
      callers,
      callees: new Map(functions.map((from) => [from, this.#callees(from)])),
      handing,
      around: new Map(code.map((one) => [one, known(one)])),
    };
  }

  #callees(from: string): Map<string, Relationship> {
    const found = new Map<string, Relationship>();
    const inside = [...this.#code].flatMap(([code, around]) => (around === from ? [code] : []));
    for (const caller of [from, ...inside])
      for (const { from: near, to } of this.#calls) if (near === caller && to !== from) found.set(to, 'call');
    for (const [property, { puts, calledBy }] of this.#holders) {
      if (!calledBy.has(from)) continue;
      const held = [...this.#heldBy(property)].filter((one) => one !== from && !inside.includes(one));
      const isOne = property.startsWith('T') && new Set(puts.map(({ value }) => value)).size === 1;
      const add = (to: string, relationship: Relationship): void => addSurest(found, to, relationship);
      if (held.length === 0 || held.length > 3)
        add(property, puts.some(({ value }) => value !== property) ? 'possible-call' : 'call');
      else for (const one of held) add(one, isOne ? 'call' : 'possible-call');
    }
    for (const { from: near, to } of this.#names)
      if (near === from && to !== from && !found.has(to)) found.set(to, 'use');
    return found;
  }
}

const SURER: readonly Relationship[] = ['use', 'possible-call', 'call'];

function addSurest(found: Map<string, Relationship>, place: string, relationship: Relationship): void {
  const known = found.get(place);
  if (!known || SURER.indexOf(relationship) > SURER.indexOf(known)) found.set(place, relationship);
}
