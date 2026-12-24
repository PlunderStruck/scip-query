/** What leads to a place in the code and what it sets off, step by step across the project, and the way from one to another. */
import { getSourceLines } from '../../source/source-text.js';
import type { ScipDatabase } from '../../storage/db.js';
import { isWithin, type Place } from '../../symbols/places.js';
import { resolvePlace } from '../../symbols/place-lookup.js';
import { stepsAbove } from '../../symbols/steps-above.js';
import { stepsBelow } from '../../symbols/steps-below.js';
import type { Step, Steps } from '../../symbols/steps.js';

/** Code that a trace comes past. */
export interface TraceNode {
  /** Null for a whole file and for code that only a text such as `router.post('/pay')` names. */
  symbol: string | null;
  /** Name within its file; `(module level)` for code outside any declaration. */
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
  /** How many of those are left out, and why: they stand elsewhere in the tree, most of the project uses it, or there is no more room. */
  omitted: number;
  why?: 'elsewhere' | 'shared' | 'room';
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
}

/** More lines of source than this are left to `code`. */
const SOURCE_LINES = 60;
/** Files that use something before it counts as a helper of the whole project, whose own calls say little about one way through it. */
const SHARED = 20;

export function trace(
  db: ScipDatabase,
  target: string,
  { depth = Infinity, room = Infinity }: TraceOptions = {},
): Trace | null {
  const from = resolvePlace(db, target);
  if (!from) return null;
  const below = new Direction((places) => stepsBelow(db, places));
  const above = new Direction((places) => stepsAbove(db, places));
  // Whoever uses a method uses the class.
  above.know(stepsAbove(db, [from], { whole: true }));
  below.know(stepsBelow(db, [from], { whole: true }));
  const { packages, values } = below.of(from);
  const lines = from.kind === 'file' ? [] : getSourceLines(db, from.file).slice(from.startLine, from.endLine + 1);
  return {
    ...described(from),
    source: lines.length > 0 && lines.length <= SOURCE_LINES ? lines.join('\n') : null,
    packages,
    values,
    callers: above.walk(from, { depth, room, isShared: () => new Set() }),
    tests: above.of(from).tests,
    callees: below.walk(from, {
      depth,
      room,
      isShared: room === Infinity ? () => new Set() : (places) => usedInMany(db, places),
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

const NOTHING: Steps = { steps: [], packages: [], values: [], tests: 0 };

/** A place in the tree whose steps are to be added, and the row it has there. */
interface Branch {
  place: Place;
  into: TraceNode[];
  node?: TraceNode;
}

/** One way through the calls, up or down. */
class Direction {
  readonly #known = new Map<string, Steps>();

  constructor(private readonly read: (places: readonly Place[]) => Map<string, Steps>) {}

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
    { depth, room, isShared }: { depth: number; room: number; isShared: (places: readonly Place[]) => Set<string> },
  ): TraceNode[] {
    const found: TraceNode[] = [];
    const opened = new Set([from.id]);
    let free = room;
    let level: Branch[] = [{ place: from, into: found }];
    for (let at = 1; level.length > 0; at++) {
      const next = level.flatMap(({ place }) => this.of(place).steps.map(({ to }) => to));
      this.load(next);
      const helpers = isShared(next);
      const further: Branch[] = [];
      for (const { place, into, node } of level) {
        // A part that goes nowhere is no part of a way.
        const steps = this.of(place).steps.filter((step) => step.relationship !== 'part' || !this.#isPlain(step));
        const rows = steps.filter((step) => !this.#isPlain(step)).length;
        if (node && (at > depth || rows > free)) {
          if (steps.length > 0) Object.assign(node, { omitted: steps.length, why: 'room' });
          continue;
        }
        free -= rows;
        further.push(...steps.flatMap((step) => this.#grow(step, into, opened, helpers)));
      }
      level = further;
    }
    return found;
  }

  /** Adds a step to the tree. Returns it when its own steps are still to come. */
  #grow(step: Step, into: TraceNode[], opened: Set<string>, helpers: ReadonlySet<string>): Branch[] {
    const { to } = step;
    const own = this.of(to);
    const node = nodeOf(step, own);
    into.push(node);
    if (own.steps.length === 0) return [];
    const why = helpers.has(to.id) ? 'shared' : opened.has(to.id) ? 'elsewhere' : null;
    if (why) {
      Object.assign(node, { omitted: own.steps.length, why });
      return [];
    }
    opened.add(to.id);
    return [{ place: to, into: node.next, node }];
  }

  /** Whether there is nothing to say about a step but its name. */
  #isPlain({ to }: Step): boolean {
    const { steps, packages, values } = this.of(to);
    return steps.length + packages.length + values.length === 0;
  }
}

function nodeOf(
  { to, relationship, site, through, within }: Step,
  { packages, values }: Pick<Steps, 'packages' | 'values'>,
) {
  const { symbol, name, file, startLine, kind } = to;
  const node: TraceNode = {
    symbol: symbol?.symbol ?? null,
    name,
    file,
    line: kind === 'file' ? site.line : startLine,
    relationship,
    site,
    ...(through ? { through } : {}),
    within,
    next: [],
    omitted: 0,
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
  /** Every shortest way, from what comes first. */
  ways: TraceNode[];
}

/** How one place in the code leads to another. Null when one of the two is nothing. */
export function traceBetween(db: ScipDatabase, first: string, second: string): TraceBetween | null {
  const [from, to] = [resolvePlace(db, first), resolvePlace(db, second)];
  if (!from || !to) return null;
  const between = { from: described(from), to: described(to) };
  let [toFirst, toSecond] = [new Ways(db, from, to, 'calls'), new Ways(db, to, from, 'calls')];
  // Reading a value that holds a function says less than a call does.
  if (toFirst.starts.length + toSecond.starts.length === 0)
    [toFirst, toSecond] = [new Ways(db, from, to, 'all'), new Ways(db, to, from, 'all')];
  if (toSecond.starts.length > 0)
    return { ...between, relation: 'leads', start: between.from, ways: toSecond.from(from) };
  if (toFirst.starts.length > 0) return { ...between, relation: 'led', start: between.to, ways: toFirst.from(to) };
  const common = nearest(toFirst, toSecond);
  if (!common) return { ...between, relation: 'none', start: null, ways: [] };
  return {
    ...between,
    relation: 'common',
    start: described(common),
    ways: [...toFirst.from(common), ...toSecond.from(common)],
  };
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
  distance: number;
  /** The steps from it that are one closer to the end. */
  steps: Step[];
}

/** Everything that leads to a place, until something in `goal` does. */
class Ways {
  readonly reached = new Map<string, Reached>();
  /** Where in the goal the shortest ways begin. */
  readonly starts: Reached[] = [];

  constructor(
    private readonly db: ScipDatabase,
    end: Place,
    goal: Place,
    private readonly along: 'calls' | 'all',
  ) {
    this.reached.set(end.id, { place: end, distance: 0, steps: [] });
    let level = [end];
    for (let distance = 1; level.length > 0 && this.starts.length === 0; distance++) {
      const next = this.#oneFurther(level, distance);
      for (const [id, one] of next) this.reached.set(id, one);
      const found = [...next.values()];
      this.starts.push(...found.filter((one) => begins(one, goal)));
      level = found.map(({ place }) => place);
    }
  }

  /** What leads to these places and was not reached before. */
  #oneFurther(level: readonly Place[], distance: number): Map<string, Reached> {
    const above = stepsAbove(this.db, level, { whole: distance === 1 });
    const next = new Map<string, Reached>();
    for (const place of level) {
      for (const step of above.get(place.id)!.steps) {
        const readsValue = step.relationship === 'use' && !place.isFunction;
        if (this.reached.has(step.to.id) || (readsValue && this.along === 'calls')) continue;
        const known = next.get(step.to.id) ?? { place: step.to, distance, steps: [] };
        known.steps.push({ ...step, to: place });
        next.set(step.to.id, known);
      }
    }
    return next;
  }

  /** The shortest ways from a place, each step once. */
  from(start: Place): TraceNode[] {
    const shown = new Set<string>();
    const go = ({ steps }: Reached): TraceNode[] =>
      steps.map((step) => {
        const node = nodeOf(step, NOTHING);
        const next = this.reached.get(step.to.id)!;
        if (next.steps.length === 0) return node;
        if (shown.has(step.to.id)) return { ...node, omitted: next.steps.length, why: 'elsewhere' };
        shown.add(step.to.id);
        return { ...node, next: go(next) };
      });
    const own = this.reached.get(start.id);
    if (own) return go(own);
    return this.starts.map((one) => ({
      ...nodeOf(
        { to: one.place, relationship: 'part', site: { file: one.place.file, line: one.place.startLine }, within: [] },
        NOTHING,
      ),
      next: go(one),
    }));
  }
}

/** Whether a way that begins somewhere begins in the goal, which can be a call that hands on some of its code. */
const begins = ({ place, steps }: Reached, goal: Place): boolean =>
  isWithin(place, goal) || (goal.file === place.file && steps.some(({ within }) => within.includes(goal.name)));
