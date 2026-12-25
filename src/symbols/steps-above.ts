/** What goes on to a place in the code. */
import { classifyFile } from '../domain/file-kind.js';
import type { ScipDatabase } from '../storage/db.js';
import { askedAround, asksFor } from './askers.js';
import { callerAt, isField, makerOf, nameInClass } from './class-fields.js';
import { hasManyBehind } from './dispatch-declarations.js';
import { fileRouteOf } from './file-routes.js';
import { FileUsers } from './file-users.js';
import { knownPlace, type KnownPlace } from './known-places.js';
import { placeOfSymbol, startOf } from './place-contents.js';
import { usersOf, type Site, type Use, type Users, type UsersOptions } from './place-users.js';
import { isPageCode, isWithin, placesOf, type Place } from './places.js';
import { StepList, type Step, type Steps } from './steps.js';
import { isAccessor } from './symbol-parser.js';
import { documentUses, isInvocation } from './symbol-references.js';
import type { Ask } from './text-asks.js';

/** Who calls, hands on or reads places. */
export function stepsAbove(db: ScipDatabase, places: readonly Place[], options: UsersOptions = {}): Map<string, Steps> {
  const users = usersOf(db, places, options);
  const above = new Above(
    db,
    places.map((place) => [place, users.get(place.id)!]),
    options.goal,
  );
  return new Map(places.map((place) => [place.id, above.of(place, users.get(place.id)!)]));
}

/** Something put into a property in more places than this is no single function's business. */
const MANY = 20;

const isTest = (file: string): boolean => classifyFile(file) === 'test';

/** Whether one place is a property that stands outside of what has it. */
const isAddedTo = (property: Place, owner: Place): boolean =>
  !!owner.symbol && !!property.symbol?.symbol.startsWith(owner.symbol.symbol.replace(/(?:\(\))?\.$/, '#'));

function relationshipOf({ form, certain }: Use): Step['relationship'] {
  if (form === 'decorator') return 'decorates';
  if (!isInvocation(form)) return 'use';
  return certain ? 'call' : 'possible-call';
}

class Above {
  readonly #classes: ReadonlySet<number>;
  readonly #filled: ReadonlySet<number>;
  readonly #files: FileUsers;
  readonly #asks: ReadonlyMap<string, readonly Ask[]>;

  constructor(
    private readonly db: ScipDatabase,
    all: readonly (readonly [target: Place, users: Users])[],
    private readonly goal: Place | undefined,
  ) {
    const used = [...new Set(all.flatMap(([, { uses }]) => uses.map(({ symbol }) => symbol.symbolId)))];
    this.#classes = classesAmong(db, used);
    this.#filled = filledAmong(db, used);
    this.#files = new FileUsers(
      db,
      all.map(([target, { uses }]) => [target, uses]),
    );
    this.#asks = asksFor(
      db,
      all.map(([target]) => target),
    );
  }

  of(target: Place, { uses, through, putInto }: Users): Steps {
    const steps = new StepList();
    let tests = 0;
    if (target.kind === 'handed') tests += this.#addAround(steps, target);
    for (const base of through) {
      const site = { file: base.relativePath, line: base.startLine };
      const isOneOfMany = hasManyBehind(this.db, base);
      steps.add({ to: placeOfSymbol(this.db, base), relationship: 'base', site, isOneOfMany });
    }
    tests += this.#addUsers(steps, target, uses, putInto);
    if (target.kind === 'file' || target.kind === 'declaration') tests += this.#addFileUsers(steps, target, uses);
    tests += this.#addAsking(steps, target);
    if (steps.all.length === 0) {
      // Nobody here calls the property, so what is around has to do.
      if (target.kind === 'given') tests += this.#addAround(steps, target);
      else if (isField(this.db, target) && this.#startsSomething(target)) this.#addMaker(steps, target);
    }
    return { steps: steps.all, decorators: [], packages: [], values: [], tests };
  }

  /** What names the target. Returns the number of tests. */
  #addUsers(steps: StepList, target: Place, uses: readonly Use[], putInto: Users['putInto']): number {
    let tests = 0;
    for (const { use, user } of this.#usedBy(uses, target)) {
      if (this.#isOnlyTest(use.file, target)) {
        tests += 1;
        continue;
      }
      const isTarget = use.symbol.symbolId === target.symbol?.symbolId;
      const only = isTarget ? undefined : this.#handing(target, putInto(use.symbol), user.place);
      const site = { file: use.file, line: use.line };
      const shared = use.shared && !only;
      const { isOneOfMany } = use;
      const { place: to, within } = user;
      const isAbove = use.form === 'super-call';
      steps.add({ to, relationship: relationshipOf(use), site, within, shared, isOneOfMany, isAbove, only });
    }
    return tests;
  }

  /** Tests of the target are counted, unless ways from a test are looked for. */
  #isOnlyTest(file: string, target: Place): boolean {
    return isTest(file) && !isTest(target.file) && !(this.goal && isTest(this.goal.file));
  }

  /** The uses that lead to the target, each with the place it is in. */
  #usedBy(uses: readonly Use[], target: Place): { use: Use; user: KnownPlace }[] {
    const all = uses.flatMap((use) => {
      const user = this.#userOf(use, target);
      const code = this.#codeAt(use).filter((one) => one.id !== user?.place.id && !isWithin(target, one));
      return [...(user ? [user] : []), ...code.map((place) => ({ place, within: [] }))].map((one) => ({
        use,
        user: one,
      }));
    });
    // `Menu.Item = MenuItem` is a step of its own, and whoever renders a `Menu.Item` leads to that.
    const between = new Set(
      all.flatMap(({ use, user }) => (isInvocation(use.form) ? [] : user.place.symbol?.symbolId)),
    );
    return all.filter(({ use }) => !between.has(use.symbol.symbolId));
  }

  /** Code around a use that people know by another name, but which somebody may call from elsewhere. */
  #codeAt(use: Use): Place[] {
    const { goal } = this;
    if (!goal) return [];
    const inside = [this.#waitingAt(use), this.#placeAt(use)].filter((one) => one?.isFunction) as Place[];
    // Where the goal is a function, or has one, around the code, that leads on already.
    return inside.filter((one) => one.id === goal.id || !isWithin(one, goal));
  }

  /** What is handed to a call, or fills a property, leads on from where that is. Returns the number of tests. */
  #addAround(steps: StepList, target: Place): number {
    const { around, file, startLine, startChar } = target;
    if (!around) return 0;
    const asked = isPageCode(target) ? null : askedAround(this.db, around);
    const { place, within } = asked ?? callerAt(this.db, around, { line: startLine, character: startChar });
    if (place.kind === 'file') return this.#addFileUsers(steps, target, []);
    steps.add({ to: place, relationship: 'part', site: { file, line: startLine }, within });
    return 0;
  }

  /** What asks for the target by a text. Returns the number of tests. */
  #addAsking(steps: StepList, target: Place): number {
    let tests = 0;
    for (const { call, ...at } of this.#asks.get(target.id) ?? []) {
      const { file, documentId } = call;
      const { place, within } = callerAt(this.db, placesOf(this.db, documentId, file).at(at), at);
      if (isWithin(place, target)) continue;
      if (this.#isOnlyTest(file, target)) tests += 1;
      else {
        const relationship = fileRouteOf(this.db, target.file)?.isPage ? 'path' : 'text';
        steps.add({ to: place, relationship, site: { file, line: at.line }, within });
      }
    }
    return tests;
  }

  #startsSomething(field: Place): boolean {
    const { parts, direct, loads } = startOf(this.db, field).run;
    return parts.length > 0 || loads.length > 0 || direct.some(({ form }) => isInvocation(form));
  }

  /** A field that nothing uses is there for what it starts, as with an effect or a subscription. */
  #addMaker(steps: StepList, field: Place): void {
    const site = { file: field.file, line: field.startLine };
    steps.add({ to: makerOf(this.db, field), relationship: 'part', site, within: [nameInClass(field)] });
  }

  /** Who runs the target with its file, or gets it with that. Returns the number of tests. */
  #addFileUsers(steps: StepList, target: Place, uses: readonly Use[]): number {
    const users = this.#files.of(target, uses);
    const others = users.filter(({ site }) => !this.#isOnlyTest(site.file, target));
    // A path in a build script says little beside what runs the file, or uses what it holds.
    const certain = others.filter(({ relationship }) => relationship !== 'path');
    const isKnown = certain.length > 0 || steps.all.length > 0;
    for (const { site, relationship, user, shared } of isKnown ? certain : others)
      steps.add({
        to: user.place,
        relationship,
        site: { file: site.file, line: site.line },
        within: user.within,
        shared,
      });
    return users.length - others.length;
  }

  /**
   * What hands the target to the function that calls it by a property, as `Page` does in `<Button onClick={save} />`. Whatever
   * else renders a `Button` hands it something else. Undefined when that is not where it gets it from.
   */
  #handing(target: Place, sites: readonly Site[], { id, symbol }: Place): Step[] | undefined {
    if (!symbol || sites.length === 0 || sites.length > MANY) return undefined;
    const steps = new StepList();
    for (const site of sites) {
      const at = this.#putBy(target, site);
      const { place, within } = callerAt(this.db, at, { line: site.line, character: site.character });
      // A `Tree` that renders a `Tree` passes on what it was given.
      if (place.id === id) continue;
      const call = documentUses(this.db, site.documentId).find(
        (use) =>
          use.symbol === symbol.symbol &&
          isInvocation(use.form) &&
          this.#placeAt({ ...site, ...use }).id === at.id &&
          this.#waitingAt({ ...site, ...use }) === this.#waitingAt(site),
      );
      if (!call) return undefined;
      steps.add({ to: place, relationship: 'call', site: { file: site.file, line: call.line }, within });
    }
    return steps.all.length > 0 ? steps.all : undefined;
  }

  #placeAt({ documentId, file, line, character }: Site): Place {
    return placesOf(this.db, documentId, file).at({ line, character });
  }

  /** What puts a function somewhere. Code that is written right there is put by what is around it. */
  #putBy(put: Place, site: Site): Place {
    const isWritten = put.file === site.file && put.startLine === site.line && put.startChar === site.character;
    return isWritten && put.around ? put.around : this.#placeAt(site);
  }

  #waitingAt = ({ documentId, file, line, character }: Site): Place | null =>
    placesOf(this.db, documentId, file).waitingAt({ line, character });

  /** The place that uses the target here, or null when nothing runs because of it. */
  #userOf(use: Use, target: Place): KnownPlace | null {
    const at = this.#placeAt(use);
    if (isWithin(at, target)) return null;
    const user = this.#ownerOf(use, at);
    const { place } = user;
    if (isWithin(place, target) || (place.kind === 'declaration' && place.id === target.id)) return null;
    // `Menu.Item = MenuItem` names `Menu` only to add to it.
    if (!place.isFunction && isAddedTo(place, target)) return null;
    return isInvocation(use.form) || this.#isReadBy(use, target, place) ? user : null;
  }

  /** What runs in a class field runs with whoever makes the class. */
  #ownerOf(use: Use, at: Place): KnownPlace {
    // `{ 'order.paid': () => … }` in a function waits for whoever sends that.
    const waiting = this.#waitingAt(use);
    const asked = (waiting && isWithin(waiting, at) && askedAround(this.db, waiting)) || askedAround(this.db, at);
    if (asked) return asked;
    const isRun = use.form !== 'decorator' && (isInvocation(use.form) || isAccessor(use.symbol.symbol));
    return isRun ? callerAt(this.db, at, use) : knownPlace(this.db, at);
  }

  #isReadBy({ form, symbol }: Use, target: Place, place: Place): boolean {
    if (form !== 'reference' && form !== 'key') return false;
    // Whoever fills a property does not run what fills it.
    if (form === 'key' && this.#filled.has(symbol.symbolId)) return false;
    if (symbol.symbol.endsWith('#')) {
      if (this.#classes.has(symbol.symbolId)) return false;
    }
    // A type that names a value runs nothing.
    else if (place.symbol?.symbol.endsWith('#')) return false;
    // The code that makes a value is no user of it.
    return target.isFunction || place.kind !== 'file' || place.file !== target.file;
  }
}

/** Of some symbols, those of properties that something fills. */
const filledAmong = (db: ScipDatabase, symbols: readonly number[]): Set<number> =>
  idsIn(db, 'SELECT DISTINCT base_id AS id FROM fills WHERE base_id IN (SELECT value FROM json_each(?))', symbols);

const classesAmong = (db: ScipDatabase, symbols: readonly number[]): Set<number> =>
  idsIn(
    db,
    "SELECT id FROM global_symbols WHERE id IN (SELECT value FROM json_each(?)) AND documentation LIKE '```ts\nclass %'",
    symbols,
  );

const idsIn = (db: ScipDatabase, sql: string, symbols: readonly number[]): Set<number> =>
  new Set(db.all<{ id: number }>(sql, JSON.stringify(symbols)).map(({ id }) => id));
