import fc from 'fast-check';
import type { ScipDatabase } from '../../src/storage/db.js';
import { resolveSymbol } from '../../src/symbols/symbol-lookup.js';
import { type Program, programs, type Unit } from './program.js';
import { type TestProject, withProject } from './project.js';

/** How many random cases a property gets. `PROPERTY_RUNS=2000 npx vitest run tests/queries` looks harder. */
export const RUNS = Number(process.env['PROPERTY_RUNS'] ?? 60);
/** Report the first failure as it is, for properties whose cases take long to run again and again. */
export const SKIP_SHRINKING = process.env['PROPERTY_SHRINK'] === 'no';

export interface IndexedProgram extends Program {
  db: ScipDatabase;
  project: TestProject;
  /** The unit a symbol of the index stands for, or undefined for a class, a parameter and so on. */
  unitOf(symbol: string): Unit | undefined;
}

/** Index random programs and compare what a query says with what the program is. */
export const checkPrograms = (check: (program: IndexedProgram) => void | Promise<void>): Promise<void> =>
  checkProgramsWith(fc.constant(null), check);

/** The same with something random to do to each program. */
export async function checkProgramsWith<T>(
  choices: fc.Arbitrary<T>,
  check: (program: IndexedProgram, choice: T) => void | Promise<void>,
): Promise<void> {
  await fc.assert(
    fc.asyncProperty(programs, choices, (program, choice) =>
      withProject(program.files, (db, project) =>
        check({ ...program, db, project, unitOf: unitsIn(db, program) }, choice),
      ),
    ),
    { numRuns: RUNS },
  );
}

/** Finds the unit behind a symbol of an index of the program, whichever lines it now is on. */
export function unitsIn(db: ScipDatabase, { units }: Program): IndexedProgram['unitOf'] {
  const bySymbol = new Map<string, Unit>();
  for (const unit of units) {
    const { match } = resolveSymbol(db, unit.selector);
    if (!match || bySymbol.has(match.symbol)) throw new Error(`${unit.selector} finds ${match?.symbol}`);
    bySymbol.set(match.symbol, unit);
  }
  return (symbol) => bySymbol.get(symbol);
}
