/** From one place in the code to the next: what it goes on to, and what goes on to it. */
import type { Place } from './places.js';

/** One step between two places. */
export interface Step {
  to: Place;
  /**
   * `possible-call`: the call names a member of an interface or a base class, so another implementation may run.
   * `base`: a member of an interface or a base class that this one stands for, so whoever calls that may run this.
   * `use`: names a function or hands it on, or reads a value. `part`: what stands in a file, class or object, or runs under a text.
   */
  relationship: 'call' | 'possible-call' | 'base' | 'use' | 'part';
  /** Where the first call or use stands. */
  site: { file: string; line: number };
  /** The interface or class whose member the call names, when `to` is only one of those that may run. */
  through?: string;
  /** Calls such as `router.post('/pay')` that the site stands in, within the place that uses the other. */
  within: string[];
}

export interface Steps {
  steps: Step[];
  /** Packages it calls. */
  packages: string[];
  /** What it uses of the values that the project makes once when it starts, such as clients, tables and stores. */
  values: string[];
  /** Uses in tests that `steps` leaves out. */
  tests: number;
}

/** The steps from or to one place, each other place once: calling something says more than naming it. */
export class StepList {
  readonly #steps = new Map<string, Step>();

  add(step: Omit<Step, 'within'> & { within?: readonly string[] }): void {
    const known = this.#steps.get(step.to.id);
    const within = [...new Set([...(known?.within ?? []), ...(step.within ?? [])])];
    if (known && (known.relationship !== 'use' || step.relationship === 'use')) known.within = within;
    else this.#steps.set(step.to.id, { ...step, within });
  }

  get all(): Step[] {
    return [...this.#steps.values()];
  }
}
