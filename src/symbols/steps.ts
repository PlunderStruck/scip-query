/** From one place in the code to the next: what it goes on to, and what goes on to it. */
import type { Place } from './places.js';

/** One step between two places. */
export interface Step {
  to: Place;
  /**
   * `possible-call`: the call names a member of an interface or a base class, so another implementation may run.
   * `base`: a member of an interface or a base class that this one stands for, so whoever calls that may run this.
   * `use`: names a function or hands it on, or reads a value. `part`: what stands in a file, class or object, or runs under a text.
   * `load`: runs a file, and gets its default export unless it names something else, as `import('./page')` or a worker does.
   * `path`: holds the path of a file, and may do something else with it.
   * `text`: a request for a path, a message or a job goes to whatever is there under the same text.
   * `decorates`: stands below the decorator, which runs once with the class, and may put something around what it decorates.
   */
  relationship: 'call' | 'possible-call' | 'base' | 'use' | 'part' | 'load' | 'path' | 'text' | 'decorates';
  /** Where the first call or use stands. */
  site: { file: string; line: number };
  /** The interface or class whose member the call names, when `to` is only one of those that may run. */
  through?: string;
  /** The call names a property that much else fills, so what leads to it says little of what comes before. */
  shared?: boolean | undefined;
  /** The call names a member that many classes declare again, so it may run any of those. */
  isOneOfMany?: boolean | undefined;
  /** The call goes by `super`, so it runs this method and none that a class below declares. */
  isAbove?: boolean | undefined;
  /** Of all that leads to `to`, what hands it the function that it calls here. Others make it call something else. */
  only?: Step[] | undefined;
  /** Calls such as `router.post('/pay')` that the site stands in, within the place that uses the other. */
  within: string[];
}

export interface Steps {
  steps: Step[];
  /** What decorates it, or something in it. That is no step, for calling it does not run them. */
  decorators: string[];
  /** Packages it calls. */
  packages: string[];
  /** What it uses of the values that the project makes once when it starts, such as clients, tables and stores. */
  values: string[];
  /** Uses in tests that `steps` leaves out. */
  tests: number;
}

/** Ways to get somewhere, the surest last. */
const SAYS_LESS: readonly Step['relationship'][] = [
  'decorates',
  'use',
  'path',
  'text',
  'load',
  'possible-call',
  'base',
  'part',
  'call',
];

/** The steps from or to one place, each other place once: calling something says more than naming it. */
export class StepList {
  readonly #steps = new Map<string, Step>();

  add(step: Omit<Step, 'within'> & { within?: readonly string[] }): void {
    const known = this.#steps.get(step.to.id);
    const within = [...new Set([...(known?.within ?? []), ...(step.within ?? [])])];
    const saysMore =
      known && SAYS_LESS.indexOf(known.relationship) >= SAYS_LESS.indexOf(step.relationship) ? known : step;
    this.#steps.set(step.to.id, {
      ...saysMore,
      within,
      ...(known && limitsOf(known, step)),
    });
  }

  get all(): Step[] {
    return [...this.#steps.values()];
  }
}

/** What holds for two uses of the same: one that goes further is enough. */
const limitsOf = (one: Omit<Step, 'within'>, other: Omit<Step, 'within'>): Partial<Step> => ({
  shared: one.shared && other.shared,
  isOneOfMany: one.isOneOfMany && other.isOneOfMany,
  isAbove: one.isAbove && other.isAbove,
  only: one.only && other.only && merged([...one.only, ...other.only]),
});

function merged(all: readonly Step[]): Step[] {
  const steps = new StepList();
  all.forEach((step) => steps.add(step));
  return steps.all;
}
