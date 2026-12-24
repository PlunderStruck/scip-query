import fc from 'fast-check';
import type { Files } from './project.js';

/**
 * Random programs whose call graph is known, because the program is made from
 * it. Every query answer can then be compared with a plain computation on the
 * graph. Names repeat across files, so that only real resolution finds the
 * right one.
 */
export interface Program {
  [fc.toStringMethod]: () => string;
  files: Files;
  units: readonly Unit[];
  /** Every call, one per line. */
  calls: readonly Call[];
  /** Every import between files, one per line. */
  imports: readonly Import[];
}

/** Something that can be called. */
export interface Unit {
  /** Selects it in any query. */
  selector: string;
  name: string;
  kind: UnitKind;
  file: string;
  exported: boolean;
  isDefault: boolean;
  /** Zero-based lines of the whole declaration, and of the name. */
  startLine: number;
  endLine: number;
  nameLine: number;
  text: string;
}

export interface Call {
  /** Null for code outside every declaration, which only the main file has. */
  from: Unit | null;
  to: Unit;
  file: string;
  line: number;
}

export interface Import {
  file: string;
  line: number;
  target: string;
  /** What it brings in, or null when it brings in a whole file. */
  unit: Unit | null;
  form: ImportForm | 'reexport' | 'reexport-all';
}

type UnitKind = 'function' | 'arrow' | 'method' | 'static';
/** `main` is the code of the main file, which is no unit. */
type ShellKind = UnitKind | 'main';
type ImportForm = 'named' | 'aliased' | 'default' | 'namespace' | 'barrel' | 'star' | 'dynamic';

const NAMES = ['load', 'save', 'parse', 'render', 'check'];
const KINDS: readonly UnitKind[] = ['function', 'arrow', 'method', 'static'];
const FORMS: readonly ImportForm[] = ['named', 'aliased', 'default', 'namespace', 'barrel', 'star', 'dynamic'];
const FOLDERS = ['src', 'src/data', 'src/view/parts'];
const EXTENSIONS = ['.ts', '.tsx', '.js'];
export const MAIN = 'src/main.ts';

interface Plan {
  files: { folder: string; extension: string; units: { kind: UnitKind; exported: boolean }[] }[];
  /** Which unit calls which, both as a number to be taken modulo the count. */
  calls: { from: number; to: number; form: ImportForm }[];
  /** What the main file calls. Without any there is no main file. */
  starts: { to: number; form: ImportForm }[];
}

const plans: fc.Arbitrary<Plan> = fc.record({
  files: fc.array(
    fc.record({
      folder: fc.constantFrom(...FOLDERS),
      extension: fc.constantFrom(...EXTENSIONS),
      units: fc.array(fc.record({ kind: fc.constantFrom(...KINDS), exported: fc.boolean() }), {
        minLength: 1,
        maxLength: NAMES.length,
      }),
    }),
    { minLength: 1, maxLength: 6 },
  ),
  calls: fc.array(fc.record({ from: fc.nat(200), to: fc.nat(200), form: fc.constantFrom(...FORMS) }), {
    maxLength: 24,
  }),
  starts: fc.array(fc.record({ to: fc.nat(200), form: fc.constantFrom(...FORMS) }), { maxLength: 4 }),
});

export const programs: fc.Arbitrary<Program> = plans.map(write);

/** Writes one file line by line. */
class Page {
  readonly lines: string[] = [];
  readonly taken = new Set<string>();

  constructor(readonly path: string) {}

  add(line: string): number {
    return this.lines.push(line) - 1;
  }

  freeName(wanted: string): string {
    let name = wanted;
    for (let count = 2; this.taken.has(name); count += 1) name = `${wanted}${count}`;
    this.taken.add(name);
    return name;
  }
}

function write(plan: Plan): Program {
  const shells = plan.files.flatMap(({ folder, extension, units }, at) =>
    units.map((unit, position): Shell => {
      return { ...unit, name: NAMES[position]!, file: `${folder}/file${at}${extension}` };
    }),
  );
  const main: Shell = { kind: 'main', name: '', exported: false, file: MAIN };
  const pick = (number: number): Shell => shells[number % shells.length]!;
  const calls = [
    ...plan.calls.map(({ from, to, form }) => ({ from: pick(from), to: pick(to), form })),
    ...plan.starts.map(({ to, form }) => ({ from: main, to: pick(to), form })),
  ];
  const defaults = new Map<string, Shell>();
  for (const call of calls) {
    const { from, to, form } = call;
    if (from.file === to.file) continue;
    // A file has one default export at most.
    if (form === 'default' && (defaults.get(to.file) ?? to) !== to) call.form = 'named';
    if (call.form === 'default') defaults.set(to.file, to);
    else to.exported = true;
  }

  const units = new Map<Shell, Unit>();
  const imports: Omit<Import, 'unit'>[] = [];
  const importedUnits: (Shell | null)[] = [];
  const placed: { from: Shell; to: Shell; file: string; line: number }[] = [];
  const files: Record<string, string> = {};
  const note = (entry: Omit<Import, 'unit'>, unit: Shell | null): void => {
    imports.push(entry);
    importedUnits.push(unit);
  };

  /** Files that pass units on under another name, and files that pass on all another one exports. */
  const barrels = new Map<string, Set<Shell>>();
  const stars = new Map<string, string>();
  const everyone = plan.starts.length > 0 ? [...shells, main] : shells;
  for (const path of new Set(everyone.map(({ file }) => file))) {
    const page = new Page(path);
    const own = everyone.filter(({ file }) => file === path);
    for (const unit of own) page.taken.add(nameOf(unit));
    const outgoing = calls.filter(({ from, to }) => from.file === path && to.file !== path);
    const local = new Map<(typeof calls)[number], string>();
    const namespaces = new Map<string, string>();
    const known = new Map<string, string>();
    for (const call of outgoing) {
      const { to, form } = call;
      if (form === 'dynamic') continue;
      const key = `${form} ${to.file} ${nameOf(to)}`;
      let name = known.get(key);
      if (form === 'namespace') {
        const namespace = namespaces.get(to.file) ?? page.freeName('part');
        if (!namespaces.has(to.file)) {
          namespaces.set(to.file, namespace);
          const line = page.add(`import * as ${namespace} from '${specifier(path, to.file)}';`);
          note({ file: path, line, target: to.file, form }, null);
        }
        name = `${namespace}.${nameOf(to)}`;
      } else if (!name) {
        const relay = `src/${form}${to.file.replace(/\W/g, '_')}.ts`;
        if (form === 'barrel') (barrels.get(relay) ?? barrels.set(relay, new Set()).get(relay)!).add(to);
        if (form === 'star') stars.set(relay, to.file);
        const wanted = form === 'barrel' ? `Any${nameOf(to)}` : nameOf(to);
        name = page.freeName(form === 'aliased' ? `my${nameOf(to)}` : wanted);
        const target = form === 'barrel' || form === 'star' ? relay : to.file;
        const named = name === wanted ? `{ ${name} }` : `{ ${wanted} as ${name} }`;
        const line = page.add(`import ${form === 'default' ? name : named} from '${specifier(path, target)}';`);
        note({ file: path, line, target, form }, to);
      }
      known.set(key, name);
      local.set(call, name);
    }
    for (const unit of own) {
      page.add('');
      const startLine = page.lines.length;
      const { opening, closing, nameLine } = shapeOf(unit);
      for (const line of opening) page.add(line);
      for (const call of calls.filter(({ from }) => from === unit)) {
        const { to } = call;
        const indent = unit.kind === 'main' ? '' : isInClass(unit) ? '    ' : '  ';
        const line =
          to.file !== path && call.form === 'dynamic'
            ? `void import('${specifier(path, to.file)}').then((part) => ${callOf(to, `part.${nameOf(to)}`)});`
            : `${callOf(to, local.get(call) ?? nameOf(to))};`;
        const at = page.add(indent + line);
        placed.push({ from: unit, to, file: path, line: at });
        if (to.file !== path && call.form === 'dynamic')
          note({ file: path, line: at, target: to.file, form: 'dynamic' }, null);
      }
      for (const line of closing) page.add(line);
      if (unit.kind === 'main') continue;
      units.set(unit, {
        selector: `${path}:${startLine + nameLine + 1}`,
        name: unit.name,
        kind: unit.kind,
        file: path,
        exported: unit.exported,
        isDefault: defaults.get(path) === unit,
        startLine,
        endLine: page.lines.length - 1,
        nameLine: startLine + nameLine,
        text: page.lines.slice(startLine).join('\n'),
      });
    }
    if (defaults.has(path)) page.add(`export default ${nameOf(defaults.get(path)!)};`);
    files[path] = `${page.lines.join('\n')}\n`;
  }
  for (const [path, target] of stars) {
    files[path] = `export * from '${specifier(path, target)}';\n`;
    note({ file: path, line: 0, target, form: 'reexport-all' }, null);
  }
  for (const [path, forwarded] of barrels) {
    const page = new Page(path);
    for (const unit of forwarded) {
      const line = page.add(`export { ${nameOf(unit)} as Any${nameOf(unit)} } from '${specifier(path, unit.file)}';`);
      note({ file: path, line, target: unit.file, form: 'reexport' }, unit);
    }
    files[path] = `${page.lines.join('\n')}\n`;
  }
  return {
    [fc.toStringMethod]: () =>
      Object.entries(files)
        .map(([path, text]) => `\n// ${path}\n${text}`)
        .join(''),
    files,
    units: [...units.values()],
    calls: placed.map(({ from, to, ...rest }) => ({ from: units.get(from) ?? null, to: units.get(to)!, ...rest })),
    imports: imports.map((entry, at) => ({ ...entry, unit: importedUnits[at] ? units.get(importedUnits[at])! : null })),
  };
}

interface Shell {
  name: string;
  kind: ShellKind;
  exported: boolean;
  file: string;
}

export const isInClass = ({ kind }: { kind: ShellKind }): boolean => kind === 'method' || kind === 'static';

/** The name a file knows it by, which for a method is that of its class. */
const nameOf = (unit: Shell): string =>
  isInClass(unit) ? `${unit.name[0]!.toUpperCase()}${unit.name.slice(1)}Box` : unit.name;

function callOf(unit: Shell, name: string): string {
  if (unit.kind === 'method') return `new ${name}().${unit.name}()`;
  return unit.kind === 'static' ? `${name}.${unit.name}()` : `${name}()`;
}

function shapeOf(unit: Shell): { opening: string[]; closing: string[]; nameLine: number } {
  const prefix = unit.exported ? 'export ' : '';
  switch (unit.kind) {
    case 'main':
      return { opening: [], closing: [], nameLine: 0 };
    case 'function':
      return { opening: [`${prefix}function ${unit.name}() {`], closing: ['}'], nameLine: 0 };
    case 'arrow':
      return { opening: [`${prefix}const ${unit.name} = () => {`], closing: ['};'], nameLine: 0 };
    default: {
      const modifier = unit.kind === 'static' ? 'static ' : '';
      const opening = [`${prefix}class ${nameOf(unit)} {`, `  ${modifier}${unit.name}() {`];
      return { opening, closing: ['  }', '}'], nameLine: 1 };
    }
  }
}

function specifier(from: string, to: string): string {
  const [here, there] = [from.split('/').slice(0, -1), to.replace(/\.\w+$/, '').split('/')];
  while (here.length && here[0] === there[0]) {
    here.shift();
    there.shift();
  }
  return `${here.length ? '../'.repeat(here.length) : './'}${there.join('/')}`;
}
