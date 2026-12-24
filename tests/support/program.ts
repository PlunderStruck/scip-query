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
  /** Written as `require(…)`. */
  required: boolean;
}

type UnitKind = 'function' | 'arrow' | 'method' | 'static';
/** `main` is the code of the main file, which is no unit. */
type ShellKind = UnitKind | 'main';
type ImportForm = 'named' | 'aliased' | 'default' | 'namespace' | 'barrel' | 'star' | 'dynamic';

/** How a CommonJS file exports: where it declares, or everything at the end. */
type CommonStyle = 'inline' | 'object' | 'one by one';

const NAMES = ['load', 'save', 'parse', 'render', 'check'];
const KINDS: readonly UnitKind[] = ['function', 'arrow', 'method', 'static'];
const FORMS: readonly ImportForm[] = ['named', 'aliased', 'default', 'namespace', 'barrel', 'star', 'dynamic'];
const FOLDERS = ['src', 'src/data', 'src/view/parts'];
const EXTENSIONS = ['.ts', '.tsx', '.js', '.cjs'];
export const MAIN = 'src/main.ts';

interface Plan {
  files: { folder: string; extension: string; common: CommonStyle; units: { kind: UnitKind; exported: boolean }[] }[];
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
      common: fc.constantFrom<CommonStyle>('inline', 'object', 'one by one'),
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
  const shells = plan.files.flatMap(({ folder, extension, common, units }, at) =>
    units.map((unit, position): Shell => {
      return { ...unit, name: NAMES[position]!, file: `${folder}/file${at}${extension}`, common };
    }),
  );
  const main: Shell = { kind: 'main', name: '', exported: false, file: MAIN };
  const pick = (number: number): Shell => shells[number % shells.length]!;
  const wanted = [
    ...plan.calls.map(({ from, to, form }) => ({ from: pick(from), to: pick(to), form })),
    ...plan.starts.map(({ to, form }) => ({ from: main, to: pick(to), form })),
  ];
  const defaults = new Map<string, Shell>();
  for (const call of wanted) {
    const { from, to, form } = call;
    if (from.file === to.file) continue;
    // A file has one default export at most.
    if (form === 'default' && (defaults.get(to.file) ?? to) !== to) call.form = 'named';
    if (call.form === 'default') defaults.set(to.file, to);
    else to.exported = true;
  }

  // `module.exports = load` cannot be taken apart by an import, only by a `require`. And whoever
  // holds the whole of such a file holds `load` itself, so nobody does that to reach something else.
  const calls = wanted.filter(
    ({ from, to, form }) =>
      from.file === to.file ||
      !isCommon(to.file) ||
      !defaults.has(to.file) ||
      form === 'default' ||
      (isCommon(from.file) && ['named', 'aliased'].includes(form)),
  );
  for (const shell of shells)
    shell.inline = isCommon(shell.file) && shell.exported && shell.common === 'inline' && !defaults.has(shell.file);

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
    const required = isCommon(path);
    for (const call of outgoing) {
      const { to, form } = call;
      if (form === 'dynamic') continue;
      const key = `${form} ${to.file} ${nameOf(to)}`;
      let name = known.get(key);
      if (form === 'namespace') {
        const namespace = namespaces.get(to.file) ?? page.freeName('part');
        if (!namespaces.has(to.file)) {
          namespaces.set(to.file, namespace);
          const line = page.add(
            required
              ? `const ${namespace} = require('${specifier(path, to.file)}');`
              : `import * as ${namespace} from '${specifier(path, to.file)}';`,
          );
          note({ file: path, line, target: to.file, form, required }, null);
        }
        name = `${namespace}.${nameOf(to)}`;
      } else if (!name) {
        const relay = `src/${form}${to.file.replace(/\W/g, '_')}.ts`;
        if (form === 'barrel') (barrels.get(relay) ?? barrels.set(relay, new Set()).get(relay)!).add(to);
        if (form === 'star') stars.set(relay, to.file);
        const wanted = form === 'barrel' ? `Any${nameOf(to)}` : nameOf(to);
        name = page.freeName(form === 'aliased' ? `my${nameOf(to)}` : wanted);
        const target = form === 'barrel' || form === 'star' ? relay : to.file;
        const from = `'${specifier(path, target)}'`;
        const line = page.add(
          required
            ? `const ${taken(form, target, wanted, name)} = require(${from});`
            : `import ${brought(form, wanted, name)} from ${from};`,
        );
        note({ file: path, line, target, form, required }, to);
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
            : `${callOf(to, local.get(call) ?? (to.inline ? `exports.${nameOf(to)}` : nameOf(to)))};`;
        const at = page.add(indent + line);
        placed.push({ from: unit, to, file: path, line: at });
        if (to.file !== path && call.form === 'dynamic')
          note({ file: path, line: at, target: to.file, form: 'dynamic', required: false }, null);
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
    if (isCommon(path)) for (const line of commonExports(own, defaults.get(path))) page.add(line);
    else if (defaults.has(path)) page.add(`export default ${nameOf(defaults.get(path)!)};`);
    files[path] = `${page.lines.join('\n')}\n`;
  }
  for (const [path, target] of stars) {
    files[path] = `export * from '${specifier(path, target)}';\n`;
    note({ file: path, line: 0, target, form: 'reexport-all', required: false }, null);
  }
  for (const [path, forwarded] of barrels) {
    const page = new Page(path);
    for (const unit of forwarded) {
      const line = page.add(`export { ${nameOf(unit)} as Any${nameOf(unit)} } from '${specifier(path, unit.file)}';`);
      note({ file: path, line, target: unit.file, form: 'reexport', required: false }, unit);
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
  common?: CommonStyle;
  /** Declared as `exports.name = …`. */
  inline?: boolean;
}

export const isCommon = (path: string): boolean => path.endsWith('.cjs');

/** What stands between `import` and `from`. */
function brought(form: ImportForm, wanted: string, name: string): string {
  if (form === 'default') return name;
  return name === wanted ? `{ ${name} }` : `{ ${wanted} as ${name} }`;
}

/** What stands before `= require(…)`. */
function taken(form: ImportForm, target: string, wanted: string, name: string): string {
  if (form === 'default') return isCommon(target) ? name : `{ default: ${name} }`;
  return name === wanted ? `{ ${name} }` : `{ ${wanted}: ${name} }`;
}

/** The end of a CommonJS file. */
function commonExports(own: readonly Shell[], whole: Shell | undefined): string[] {
  const names = own.filter(({ exported, inline }) => exported && !inline).map(nameOf);
  if (whole) return [`module.exports = ${nameOf(whole)};`, ...names.map((name) => `module.exports.${name} = ${name};`)];
  if (names.length === 0) return own.some(({ inline }) => inline) ? [] : ['module.exports = {};'];
  return own[0]!.common === 'object'
    ? [`module.exports = { ${names.join(', ')} };`]
    : names.map((name) => `exports.${name} = ${name};`);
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
  if (unit.inline) return inlineShapeOf(unit);
  const prefix = unit.exported && !isCommon(unit.file) ? 'export ' : '';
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

/** `exports.name = …` */
function inlineShapeOf(unit: Shell): { opening: string[]; closing: string[]; nameLine: number } {
  const target = `exports.${nameOf(unit)} =`;
  if (!isInClass(unit))
    return {
      opening: [`${target} ${unit.kind === 'arrow' ? '() =>' : 'function ()'} {`],
      closing: ['};'],
      nameLine: 0,
    };
  const modifier = unit.kind === 'static' ? 'static ' : '';
  const opening = [`${target} class ${nameOf(unit)} {`, `  ${modifier}${unit.name}() {`];
  return { opening, closing: ['  }', '};'], nameLine: 1 };
}

function specifier(from: string, to: string): string {
  const [here, there] = [from.split('/').slice(0, -1), to.replace(/\.(ts|tsx|js)$/, '').split('/')];
  while (here.length && here[0] === there[0]) {
    here.shift();
    there.shift();
  }
  return `${here.length ? '../'.repeat(here.length) : './'}${there.join('/')}`;
}
