/** What a place in the code goes on to. */
import { basename } from 'node:path';
import { classifyFile } from '../domain/file-kind.js';
import type { SymbolMatch } from '../domain/types.js';
import type { ScipDatabase } from '../storage/db.js';
import type { FileLoad } from '../storage/file-imports.js';
import { codeRunningFor, runningFor, type FillingCode } from './dispatch-declarations.js';
import { givenBy, unnamedExports, wholeUses } from './file-loads.js';
import { heldBy } from './held-paths.js';
import { goesOn, placeOfSymbol, runIn, type Contents } from './place-contents.js';
import { isWithin, placesOf, type Place } from './places.js';
import { StepList, type Step, type Steps } from './steps.js';
import { declarationsNamed, packageOf } from './symbol-lookup.js';
import { isAccessor, isKey, isMember, nameInFile } from './symbol-parser.js';
import { isInvocation, type DocumentUse } from './symbol-references.js';
import { answersTo, type Ask } from './text-asks.js';

/** More classes than this behind one interface say nothing about where a call goes. */
const FEW = 3;
/** The package that brings what every program has, such as `Map`. */
const STANDARD = 'typescript';

/**
 * What places call, hand on and hold, in the order of the code. `whole` also counts the methods of a class, which making
 * one of it does not run.
 */
export function stepsBelow(db: ScipDatabase, places: readonly Place[], { whole = false } = {}): Map<string, Steps> {
  const contents = new Map(places.map((place) => [place.id, runIn(db, place, { whole })]));
  const below = new Below(db, places, contents, whole);
  return new Map(places.map((place) => [place.id, below.of(place)]));
}

interface Found {
  steps: StepList;
  /** Members it calls, whatever runs for them. */
  called: Place[];
  decorators: Set<string>;
  packages: Set<string>;
  values: Set<string>;
}

class Below {
  /** What the project declares of all that is used. */
  readonly #declared: ReadonlyMap<string, SymbolMatch>;
  /** What may run for a member of an interface or base class, or for a property that holds a function. */
  readonly #behind: ReadonlyMap<number, readonly SymbolMatch[]>;
  readonly #codeBehind: ReadonlyMap<number, readonly FillingCode[]>;

  constructor(
    private readonly db: ScipDatabase,
    places: readonly Place[],
    private readonly contents: ReadonlyMap<string, Contents>,
    private readonly whole: boolean,
  ) {
    const uses = [...contents.values()].flatMap(({ direct }) => direct);
    const called = new Set(uses.filter(({ form }) => isInvocation(form)).map(({ symbol }) => symbol));
    this.#declared = declarationsNamed(db, [...new Set(uses.map(({ symbol }) => symbol))]);
    const members = [
      ...places.flatMap(({ symbol }) => symbol ?? []),
      ...[...called].flatMap((name) => this.#declared.get(name) ?? []),
    ].filter(({ symbol }) => isMember(symbol));
    const open = [...new Map(members.map((one) => [one.symbolId, one])).values()];
    this.#behind = runningFor(db, open);
    this.#codeBehind = codeRunningFor(db, open);
  }

  of(from: Place): Steps {
    const { parts, direct, loads, asks } = this.contents.get(from.id)!;
    const found: Found = {
      steps: new StepList(),
      called: [],
      decorators: new Set(),
      packages: new Set(),
      values: new Set(),
    };
    const site = (line: number): { file: string; line: number } => ({ file: from.file, line });
    for (const part of [...parts, ...this.#unnamedIn(from)])
      found.steps.add({ to: part, relationship: 'part', site: site(part.startLine) });
    // Nothing in an interface runs, but what stands behind it does.
    if (from.symbol && !from.isFunction && isMember(from.symbol.symbol))
      for (const to of this.#running(from.symbol, from))
        found.steps.add({ to, relationship: 'possible-call', site: site(from.startLine) });
    const asked = new Set(asks.map(({ call }) => call.key));
    for (const use of direct) this.#follow(use, from, found, asked);
    for (const load of loads) this.#load(load, direct, from, found);
    for (const ask of asks) this.#ask(ask, ask.line, from, found);
    const steps = found.steps.all;
    // `api.load()` names `api` on the way to `load`.
    const reached = [...found.called, ...steps.flatMap(({ to, relationship }) => (relationship === 'use' ? [] : [to]))];
    return {
      steps: steps
        .filter(
          ({ to, relationship }) =>
            relationship !== 'use' || to.isFunction || to.kind === 'file' || !reached.some((one) => isWithin(one, to)),
        )
        .sort((left, right) => left.site.line - right.site.line),
      decorators: [...found.decorators],
      packages: [...found.packages].sort(),
      values: [...found.values],
      tests: 0,
    };
  }

  /** What a file exports without a name, when something uses the file as a whole. */
  #unnamedIn = ({ kind, documentId }: Place): readonly Place[] =>
    kind === 'file' && wholeUses(this.db, documentId).length > 0 ? unnamedExports(this.db, documentId) : [];

  #follow(use: DocumentUse, from: Place, found: Found, asked: ReadonlySet<string>): void {
    const { symbol, form } = use;
    if (form === 'decorator') {
      found.decorators.add(nameInFile(symbol).replace(/\(\)$/, ''));
      return;
    }
    const match = this.#declared.get(symbol);
    if (match) this.#use(use, match, from, found, asked);
    else if (isInvocation(form) && moduleOf(symbol) !== STANDARD) found.packages.add(moduleOf(symbol));
  }

  #use(use: DocumentUse, match: SymbolMatch, from: Place, found: Found, asked: ReadonlySet<string>): void {
    const { form } = use;
    const to = placeOfSymbol(this.db, match);
    if (isWithin(to, from) && !this.#isRunByFile(use, to, from)) return;
    if (isInvocation(form)) this.#call(use, match, to, from, found);
    else if (form === 'reference' || form === 'key') {
      this.#name(use, to, from, found);
      // `PATHS[kind]` may be any of what `PATHS` holds.
      for (const ask of heldBy(this.db, to)) if (!asked.has(ask.call.key)) this.#ask(ask, use.line, from, found);
    }
  }

  /** A script that ends in `main()` runs that, though it stands in the same file. */
  #isRunByFile = ({ form }: DocumentUse, to: Place, from: Place): boolean =>
    !this.whole && from.kind === 'file' && (to.isFunction || isInvocation(form));

  #call({ line, form }: DocumentUse, match: SymbolMatch, to: Place, from: Place, found: Found): void {
    found.called.push(to);
    const site = { file: from.file, line };
    if (form === 'super-call') found.steps.add({ to, relationship: 'call', site, isAbove: true });
    else this.#dispatch(match, to, from, site, found.steps);
  }

  /** The step to what a call names, and those to what may run for that. */
  #dispatch(match: SymbolMatch, to: Place, from: Place, site: Step['site'], steps: StepList): void {
    const { symbol } = match;
    const others = [...this.#running(match, from, FEW + 1)];
    const some = others.length <= FEW;
    const behind = [this.#behind, this.#codeBehind].reduce(
      (all, one) => all + (one.get(match.symbolId)?.length ?? 0),
      0,
    );
    // What the key of an object holds stands right there.
    if (isKey(symbol) && behind === 1 && others.length === 1) {
      steps.add({ to: others[0]!, relationship: 'call', site });
      return;
    }
    if (to.isFunction || others.length === 0 || !some)
      steps.add({ to, relationship: behind > 0 ? 'possible-call' : 'call', site });
    if (!some) return;
    const through = nameInFile(symbol).replace(/\.[^.]+$/, '');
    for (const one of others) steps.add({ to: one, relationship: 'possible-call', site, through });
  }

  /** Something named without a call: a getter runs, a function is handed on, and a value is read. */
  #name({ symbol, line }: DocumentUse, to: Place, from: Place, { steps, values }: Found): void {
    const site = { file: from.file, line };
    if (isAccessor(symbol)) steps.add({ to, relationship: 'call', site });
    else if (to.isFunction || to.kind === 'file' || (to.holdsCode && !symbol.endsWith('#') && goesOn(this.db, to)))
      steps.add({ to, relationship: 'use', site });
    else if (to.isMade && !symbol.includes('#')) values.add(to.name === 'default' ? basename(to.file) : to.name);
  }

  #load(load: FileLoad, uses: readonly DocumentUse[], from: Place, { steps }: Found): void {
    const how = { relationship: load.isCertain ? 'load' : 'path', site: { file: from.file, line: load.line } } as const;
    const given = givenBy(this.db, load, uses);
    // `export { default } from './page'` is only on the way.
    if (!given || given.file === load.target)
      steps.add({ to: placesOf(this.db, load.targetId, load.target).file, ...how });
    if (given) steps.add({ to: given, ...how });
  }

  #ask(ask: Ask, line: number, from: Place, { steps }: Found): void {
    for (const { place: to, isPage } of answersTo(this.db, ask)) {
      if (isWithin(to, from) || (isTest(to.file) && !isTest(from.file))) continue;
      steps.add({ to, relationship: isPage ? 'path' : 'text', site: { file: from.file, line } });
    }
  }

  /** What may run for a member, up to a number of places. */
  *#running(match: SymbolMatch, from: Place, most = Infinity): Generator<Place> {
    let found = 0;
    for (const place of this.#allRunning(match)) {
      if (found === most) return;
      if (isWithin(place, from) || (isTest(place.file) && !isTest(from.file))) continue;
      found += 1;
      yield place;
    }
  }

  *#allRunning({ symbolId }: SymbolMatch): Generator<Place> {
    for (const one of this.#behind.get(symbolId) ?? []) {
      const place = placeOfSymbol(this.db, one);
      // A property that holds what another one held is only on the way, and `const save = debounce(…)` is a function too.
      if (place.isFunction || !isMember(one.symbol)) yield place;
    }
    for (const { documentId, file, ...at } of this.#codeBehind.get(symbolId) ?? []) {
      const place = placesOf(this.db, documentId, file).given(at);
      if (place) yield place;
    }
  }
}

const isTest = (file: string): boolean => classifyFile(file) === 'test';

/** `fs` for what comes with Node, otherwise the package. */
const moduleOf = (symbol: string): string => /`"(?:node:)?([^"]+)"`/.exec(symbol)?.[1] ?? packageOf(symbol);
