import { expect } from 'vitest';
import { trace, traceBetween, type TraceNode } from '../../src/queries/navigation/trace.js';
import type { ScipDatabase } from '../../src/storage/db.js';

const everything = (nodes: readonly TraceNode[]): TraceNode[] =>
  nodes.flatMap((node) => [node, ...everything(node.next)]);

const namesIn = (nodes: readonly TraceNode[], among: ReadonlySet<string>): string[] =>
  [...new Set(everything(nodes).map(({ name }) => name.replace('()', '')))].filter((name) => among.has(name)).sort();

/** Checks that `trace` leads from some functions to what runs because of them and to nothing else, and back. */
export function expectLeads(
  db: ScipDatabase,
  links: readonly { name: string; runs: readonly string[] }[],
  works: readonly string[],
): void {
  const [starts, ends] = [new Set(links.map(({ name }) => name)), new Set(works)];
  for (const { name, runs } of links) {
    expect({ name, runs: namesIn(trace(db, name)!.callees, ends) }).toEqual({ name, runs });
    for (const work of ends) {
      const leads = traceBetween(db, name, work)?.relation === 'leads';
      expect({ name, work, leads }).toEqual({ name, work, leads: runs.includes(work) });
    }
  }
  for (const work of ends) {
    const from = links.filter(({ runs }) => runs.includes(work)).map(({ name }) => name);
    expect({ work, from: namesIn(trace(db, work)!.callers, starts) }).toEqual({ work, from: from.sort() });
  }
}
