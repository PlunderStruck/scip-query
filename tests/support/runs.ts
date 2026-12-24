/** How many random cases a property gets. `PROPERTY_RUNS=2000 npx vitest run tests/queries` looks harder. */
export const RUNS = Number(process.env['PROPERTY_RUNS'] ?? 60);
