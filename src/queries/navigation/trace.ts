/** What leads to a place in the code and what it sets off, step by step across the project, and the way from one to another. */
import { getSourceLines } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import { isWithin, placesOf, type Place } from '../../symbols/places.js';
import { resolvePlace } from '../../symbols/place-lookup.js';
import { stepsAbove } from '../../symbols/steps-above.js';
import { stepsBelow } from '../../symbols/steps-below.js';
import type { Step, Steps } from '../../symbols/steps.js';

/** Code that a trace comes past. */
export interface TraceNode {
  /** Null for a whole file and for code that only a text such as `router.post('/pay')` names. */
  symbol: string | null;
  /** Name within its file; `(module level)` for code outside any declaration, and the path for a file as a whole. */
  name: string;
  file: string;
  /** Where it is declared, or for code outside any declaration where the use is. Zero-based. */
  line: number;
  /** `part`: it stands in what comes before it, or the other way around. Otherwise how one uses the other. */
  relationship: Step['relationship'];
  /** Where the first call or use stands. */
  site: Step['site'];
  /** The interface or base class whose member the call names, when this is only one of those that may run. */
  through?: string;
  /** Calls such as `router.post('/pay')` that hand on the code in which it uses the other. */
  within: string[];
  /** Who calls a caller, or what a callee calls. */
  next: TraceNode[];
  /**
   * How many of those are left out, and why: they stand elsewhere in the tree, most of the project uses it, only the path
   * of a file or a decorator leads there, or there is no more room.
   */
  omitted: number;
  why?: 'elsewhere' | 'shared' | 'path' | 'decorates' | 'room';
  /** What decorates it. Those run with the class, and not when it is called. */
  decorators: string[];
  /** Packages it calls directly. */
  packages: string[];
  /** What it uses of the values that the project makes once when it starts, such as clients, tables and stores. */
  values: string[];
}

export interface Traced {
  symbol: string | null;
  name: string;
  file: string;
  startLine: number;
  endLine: number;
}

export interface Trace extends Traced {
  /** Its source, unless it is a file or long. */
  source: string | null;
  decorators: string[];
  packages: string[];
  values: string[];
  /** What leads to it. Without uses in tests, whose number is `tests`. */
  callers: TraceNode[];
  tests: number;
  /** What it sets off, in the order of the code. */
  callees: TraceNode[];
}

export interface TraceOptions {
  /** Steps to follow each way. */
  depth?: number;
  /** Rows each way to stop at, without those there is nothing to say about but their name. */
  room?: number;
  /** Go on from what the whole project uses as well. Without an end to the room it always does. */
  helpers?: boolean;
}

/** More lines of source than this are left to `code`. */
const SOURCE_LINES = 60;
/** Files that use something before it counts as a helper of the whole project, whose own calls say little about one way through it. */
const SHARED = 20;

export function trace(
  db: ScipDatabase,
  target: string,
  { depth = Infinity, room = Infinity, helpers = room === Infinity }: TraceOptions = {},
): Trace | null {
  const from = resolvePlace(db, target);
  if (!from) return null;
  const below = new Direction('below', (places) => stepsBelow(db, places));
  const above = new Direction('above', (places) => stepsAbove(db, places));
  // Whoever uses a method uses the class.
  above.know(stepsAbove(db, [from], { whole: true }));
  below.know(stepsBelow(db, [from], { whole: true }));
  const { decorators, packages, values } = below.of(from);
  const lines = from.kind === 'file' ? [] : getSourceLines(db, from.file).slice(from.startLine, from.endLine + 1);
  return {
    ...described(from),
    source: lines.length > 0 && lines.length <= SOURCE_LINES ? lines.join('\n') : null,
    decorators,
    packages,
    values,
    callers: above.walk(from, { depth, room, helpers, isShared: () => new Set() }),
    tests: above.of(from).tests,
    callees: below.walk(from, {
      depth,
      room,
      helpers,
      isShared: helpers ? () => new Set() : (places) => usedInMany(db, places),
    }),
  };
}

const described = ({ symbol, name, file, startLine, endLine, kind }: Place): Traced => ({
  symbol: symbol?.symbol ?? null,
  name: kind === 'file' ? file : name,
  file,
  startLine,
  endLine: endLine === Infinity ? startLine : endLine,
});

const NOTHING: Steps = { steps: [], decorators: [], packages: [], values: [], tests: 0 };

/** Steps to be added to the tree, below the row of the place that they go out from. */
interface Branch {
  steps: readonly Step[];
  into: TraceNode[];
  node?: TraceNode;
}

/** One way through the calls, up or down. */
class Direction {
  readonly #known = new Map<string, Steps>();

  constructor(
    private readonly way: 'above' | 'below',
    private readonly read: (places: readonly Place[]) => Map<string, Steps>,
  ) {}

  of(place: Place): Steps {
    // Nothing leads to the code of a file but whatever starts it.
    if (!this.#known.has(place.id)) this.load([place]);
    return this.#known.get(place.id) ?? NOTHING;
  }

  know(steps: ReadonlyMap<string, Steps>): void {
    for (const [id, one] of steps) this.#known.set(id, one);
  }

  load(places: readonly Place[]): void {
    const fresh = new Map(places.map((place) => [place.id, place] as const));
    for (const id of fresh.keys()) if (this.#known.has(id)) fresh.delete(id);
    if (fresh.size > 0) this.know(this.read([...fresh.values()]));
  }

  /** Goes one step further from every place at once, so that what is near comes before what is far when there is no more room. */
  walk(
    from: Place,
    {
      depth,
      room,
      helpers: isAll,
      isShared,
    }: Required<TraceOptions> & { isShared: (places: readonly Place[]) => Set<string> },
  ): TraceNode[] {
    const found: TraceNode[] = [];
    const opened = new Set([from.id]);
    let free = room;
    let level: Branch[] = [{ steps: this.of(from).steps, into: found }];
    for (let at = 1; level.length > 0; at++) {
      const next = level.flatMap(({ steps }) => steps.map(({ to }) => to));
      this.load(next);
      const helpers = isShared(next);
      const further: Branch[] = [];
      for (const { steps: all, into, node } of level) {
        const steps = all.filter((step) => this.way === 'above' || !this.#saysNothing(step, all));
        const rows = steps.filter((step) => !this.#isPlain(step)).length;
        if (node && (at > depth || rows > free)) {
          if (steps.length > 0) Object.assign(node, { omitted: steps.length, why: 'room' });
          continue;
        }
        free -= rows;
        further.push(...steps.flatMap((step) => this.#grow(step, into, opened, helpers, isAll)));
      }
      level = further;
    }
    return found;
  }

  /** Adds a step to the tree. Returns it when its own steps are still to come. */
  #grow(step: Step, into: TraceNode[], opened: Set<string>, helpers: ReadonlySet<string>, isAll: boolean): Branch[] {
    const { to, only } = step;
    const own = this.of(to);
    const node = nodeOf(step, own);
    into.push(node);
    if (only) return [{ steps: only, into: node.next, node }];
    if (own.steps.length === 0) return [];
    const why = this.#endsAt(step, helpers, isAll) ?? (opened.has(to.id) ? 'elsewhere' : null);
    if (why) {
      Object.assign(node, { omitted: own.steps.length, why });
      return [];
    }
    opened.add(to.id);
    return [{ steps: own.steps, into: node.next, node }];
  }

  /** Why the tree does not go on from a step, however much room there is. */
  #endsAt({ to, relationship, shared }: Step, helpers: ReadonlySet<string>, isAll: boolean): TraceNode['why'] | null {
    if (helpers.has(to.id) || (shared && !isAll)) return 'shared';
    return (relationship === 'path' || relationship === 'decorates') && !isAll ? relationship : null;
  }

  /**
   * A part that goes nowhere says nothing, but what holds it says where it is. The same goes for a file beside something in
   * it, when loading the file does no more than that.
   */
  #saysNothing(step: Step, all: readonly Step[]): boolean {
    const { to, relationship } = step;
    if (relationship === 'part') return this.#isPlain(step);
    const beside = to.kind === 'file' ? all.filter((one) => one !== step && one.to.file === to.file) : [];
    const isSaid = (next: Step): boolean =>
      (next.relationship === 'part' && this.#isPlain(next)) || beside.some((one) => one.to.id === next.to.id);
    return beside.length > 0 && this.of(to).steps.every(isSaid);
  }

  /** Whether there is nothing to say about a step but its name. */
  #isPlain({ to }: Step): boolean {
    const { steps, decorators, packages, values } = this.of(to);
    return steps.length + decorators.length + packages.length + values.length === 0;
  }
}

function nodeOf(
  { to, relationship, site, through, within }: Step,
  { decorators, packages, values }: Pick<Steps, 'decorators' | 'packages' | 'values'>,
) {
  const { symbol, name, file, startLine, kind } = to;
  const isWhole = kind === 'file' && file !== site.file;
  const node: TraceNode = {
    symbol: symbol?.symbol ?? null,
    name: isWhole ? file : name,
    file,
    line: kind === 'file' && !isWhole ? site.line : startLine,
    relationship,
    site,
    ...(through ? { through } : {}),
    within,
    next: [],
    omitted: 0,
    decorators,
    packages,
    values,
  };
  return node;
}

function usedInMany(db: ScipDatabase, places: readonly Place[]): Set<string> {
  return new Set(
    db
      .all<{ symbol: string }>(
        `SELECT gs.symbol FROM mentions m JOIN chunks c ON c.id = m.chunk_id JOIN global_symbols gs ON gs.id = m.symbol_id
          WHERE m.symbol_id IN (SELECT value FROM json_each(?)) AND m.role = 0
          GROUP BY m.symbol_id HAVING COUNT(DISTINCT c.document_id) > ?`,
        JSON.stringify(places.flatMap(({ symbol }) => symbol?.symbolId ?? [])),
        SHARED,
      )
      .map(({ symbol }) => symbol),
  );
}

export interface TraceBetween {
  from: Traced;
  to: Traced;
  /**
   * `leads`: the first sets off the second. `led`: the other way around. `common`: neither, but something sets off both,
   * which is `start`. `none`: nothing does.
   */
  relation: 'leads' | 'led' | 'common' | 'none';
  start: Traced | null;
  /** The ways from what comes first, in the order of the code. */
  ways: TraceNode[];
  /** Whether these are all the ways, and not only the shortest. */
  complete: boolean;
}

/** How one place in the code leads to another. Null when one of the two is nothing. `room` is the number of steps to show. */
export function traceBetween(
  db: ScipDatabase,
  first: string,
  second: string,
  { room = Infinity }: Pick<TraceOptions, 'room'> = {},
): TraceBetween | null {
  const [from, to] = [resolvePlace(db, first), resolvePlace(db, second)];
  if (!from || !to) return null;
  const between = { from: described(from), to: described(to) };
  for (const along of ['likely', 'calls', 'all'] as const) {
    const [toSecond, toFirst] = [new Ways(db, to, from, along, room), new Ways(db, from, to, along, room)];
    if (toSecond.exist) return { ...between, relation: 'leads', start: between.from, ...toSecond.fromGoal() };
    if (toFirst.exist) return { ...between, relation: 'led', start: between.to, ...toFirst.fromGoal() };
    const isOne = isWithin(from, to) || isWithin(to, from);
    const common = along === 'all' && !isOne ? nearest(toFirst, toSecond) : null;
    if (!common) continue;
    const ways = [...toFirst.shortestFrom(common), ...toSecond.shortestFrom(common)];
    return { ...between, relation: 'common', start: described(common), ways, complete: false };
  }
  return { ...between, relation: 'none', start: null, ways: [], complete: true };
}

/** The place with the shortest ways to both. */
function nearest(one: Ways, other: Ways): Place | null {
  let best: { place: Place; steps: number } | null = null;
  for (const [id, { place, distance }] of one.reached) {
    const there = other.reached.get(id);
    if (!there || place.kind === 'file') continue;
    const steps = distance + there.distance;
    if (!best || steps < best.steps) best = { place, steps };
  }
  return best?.place ?? null;
}

interface Reached {
  place: Place;
  /** Steps from it to the end. */
  distance: number;
  /** Those from it to all that leads to the end. */
  steps: Step[];
}

/** A step on a way, with where it goes out from. */
type Leg = readonly [from: Reached, step: Step];

/** Steps by the place they go out from. */
class Chosen {
  readonly #steps = new Map<string, Step[]>();
  size = 0;

  has = ([from, step]: Leg): boolean => this.from(from.place).includes(step);

  add = ([{ place }, step]: Leg): void => {
    this.#steps.set(place.id, [...this.from(place), step]);
    this.size += 1;
  };

  from = ({ id }: Place): Step[] => this.#steps.get(id) ?? [];
}

/** Ways that are this much longer than the shortest one still say something, or up to twice as long as a short one. */
const LONGER = 3;

/** Everything that leads to a place. When `goal` is among it, only what is on ways from there, and with little `room` only on short ones. */
class Ways {
  readonly reached = new Map<string, Reached>();
  /** Where in the goal ways begin. */
  readonly #starts: Reached[] = [];
  /** Longer ways than this are not looked for. */
  #longest = Infinity;

  constructor(
    private readonly db: ScipDatabase,
    private readonly end: Place,
    private readonly goal: Place,
    /** `calls`: reading a value that holds a function says less than a call does. `likely`: nor by properties that much else fills. */
    private readonly along: 'likely' | 'calls' | 'all',
    private readonly room: number,
  ) {
    // Ways to a file or a class end at what they use of it.
    let level = [end, ...(end.isFunction ? [] : placesIn(db, end))];
    for (const place of level) this.reached.set(place.id, { place, distance: 0, steps: [] });
    for (let distance = 1; level.length > 0 && distance <= this.#longest; distance++) {
      const found = this.#oneFurther(level, distance);
      const starts = found.filter((one) => begins(one, goal));
      if (starts.length > 0 && !this.exist && room !== Infinity) this.#longest = distance + Math.min(distance, LONGER);
      this.#starts.push(...starts);
      // A way that comes back to where it began is another way from there.
      level = found.filter((one) => !starts.includes(one)).map(({ place }) => place);
    }
  }

  get exist(): boolean {
    return this.#starts.length > 0;
  }

  /** Notes each step from somewhere to these places. Returns what was not reached before. */
  #oneFurther(level: readonly Place[], distance: number): Reached[] {
    const found: Reached[] = [];
    const passed = new Set<string>();
    // A call of an interface is one step to each class behind it, however many go through it.
    let targets = level.map((place) => ({ place, called: place }));
    while (targets.length > 0) {
      const members = targets.map(({ called }) => called);
      const above = stepsAbove(this.db, members, { apart: this.goal });
      const into = targets.flatMap(({ place, called }) =>
        above
          .get(called.id)!
          .steps.filter((step) => this.#counts(step, called))
          .map((step) => ({ step, place, called })),
      );
      targets = [];
      for (const { step, place, called } of into) {
        const pass = `${step.to.id} ${place.id}`;
        if (passed.has(pass)) continue;
        passed.add(pass);
        if (step.relationship === 'base' && !isWithin(step.to, this.goal)) targets.push({ place, called: step.to });
        else this.#note({ ...step, ...(called !== place && through(called)) }, place, distance, found);
      }
    }
    return found;
  }

  /** Whether a step above a place belongs on a way to the end. */
  #counts({ to, relationship, shared, only }: Step, called: Place): boolean {
    if (isWithin(to, this.end)) return false;
    // What hands it over is a step of its own.
    if (only && !isWithin(to, this.goal)) return false;
    if (shared && this.along === 'likely' && !isWithin(to, this.goal)) return false;
    if (relationship === 'path') return this.along === 'all';
    // Whoever calls something decorated does not run its decorators.
    if (relationship === 'decorates') return this.along === 'all' || isWithin(to, this.goal);
    return this.along === 'all' || relationship !== 'use' || called.isFunction;
  }

  #note(step: Step, to: Place, distance: number, found: Reached[]): void {
    const known = this.reached.get(step.to.id);
    const from = known ?? { place: step.to, distance, steps: [] };
    from.steps.push({ ...step, to });
    if (known) return;
    this.reached.set(step.to.id, from);
    found.push(from);
  }

  /** The ways from the goal, the shortest first, and longer ones as long as there is room for all their steps. */
  fromGoal(): Pick<TraceBetween, 'ways' | 'complete'> {
    const arrivals = this.#arrivals(this.#starts);
    const legs = [...arrivals.values()].flatMap(({ at, way }) =>
      at.steps.map((step) => ({ at, way, step, length: way.length + 1 + this.reached.get(step.to.id)!.distance })),
    );
    const chosen = new Chosen();
    for (const { at, way, step, length } of legs.sort((left, right) => left.length - right.length)) {
      if (chosen.has([at, step])) continue;
      const added = [...way, [at, step] as const, ...this.#onward(step)].filter((leg) => !chosen.has(leg));
      const isRoom = length <= this.#longest && chosen.size + added.length <= this.room;
      if (chosen.size > 0 && !isRoom) break;
      added.forEach(chosen.add);
    }
    const own = this.#starts.find(({ place }) => place.id === this.goal.id);
    const parts = this.#starts.filter((one) => one !== own && chosen.from(one.place).length > 0);
    const shown = new Set<string>();
    return {
      ways: [
        ...(own ? this.#tree(own.place, chosen, shown) : []),
        ...parts.map(({ place }) => {
          const site = { file: place.file, line: place.startLine };
          const node = nodeOf({ to: place, relationship: 'part', site, within: [] }, NOTHING);
          return { ...node, next: this.#tree(place, chosen, shown) };
        }),
      ],
      complete: this.#longest === Infinity && chosen.size === legs.length,
    };
  }

  /** Every shortest way from a place. */
  shortestFrom(place: Place): TraceNode[] {
    const chosen = new Chosen();
    const reached = new Set([this.reached.get(place.id)!]);
    for (const one of reached)
      for (const step of this.#closer(one)) {
        chosen.add([one, step]);
        reached.add(this.reached.get(step.to.id)!);
      }
    return this.#tree(place, chosen, new Set());
  }

  #closer = ({ steps, distance }: Reached): Step[] =>
    steps.filter(({ to }) => this.reached.get(to.id)!.distance === distance - 1);

  /** A shortest way from where a step goes to the end. */
  #onward({ to }: Step): Leg[] {
    const at = this.reached.get(to.id)!;
    const [step] = this.#closer(at);
    return step ? [[at, step], ...this.#onward(step)] : [];
  }

  /** What can be reached from the starts, each place with a shortest way there. */
  #arrivals(starts: readonly Reached[]): Map<string, { at: Reached; way: readonly Leg[] }> {
    const arrivals = new Map(starts.map((at) => [at.place.id, { at, way: [] as readonly Leg[] }]));
    for (const { at, way } of arrivals.values())
      for (const step of at.steps)
        if (!arrivals.has(step.to.id))
          arrivals.set(step.to.id, { at: this.reached.get(step.to.id)!, way: [...way, [at, step]] });
    return arrivals;
  }

  #tree(place: Place, chosen: Chosen, shown: Set<string>): TraceNode[] {
    return chosen
      .from(place)
      .sort((left, right) => left.site.line - right.site.line)
      .map((step) => {
        const node = nodeOf(step, NOTHING);
        const omitted = chosen.from(step.to).length;
        if (shown.has(step.to.id)) return omitted > 0 ? { ...node, omitted, why: 'elsewhere' } : node;
        shown.add(step.to.id);
        return { ...node, next: this.#tree(step.to, chosen, shown) };
      });
  }
}

const placesIn = (db: ScipDatabase, place: Place): Place[] =>
  placesOf(db, place.documentId, place.file).inside.filter((one) => one.id !== place.id && isWithin(one, place));

/** How a step is called that goes by a member of an interface or a base class. */
const through = ({ name }: Place): Pick<Step, 'relationship' | 'through'> => ({
  relationship: 'possible-call',
  through: name.replace(/\.[^.]+$/, ''),
});

/** Whether a way that begins somewhere begins in the goal, which can be a call that hands on some of its code. */
const begins = ({ place, steps }: Reached, goal: Place): boolean =>
  isWithin(place, goal) || (goal.file === place.file && steps.some(({ within }) => within.includes(goal.name)));
