/**
 * The names of `scip-query/queries/<name>`. The build, the exports of `package.json` and a test read them from here.
 * They stay when a query moves to another folder.
 */
export const PUBLIC_QUERY_ENTRIES = [
  'architecture',
  'code',
  'dead',
  'health',
  'index',
  'map',
  'refs',
  'review',
  'similar',
  'trace',
] as const;

type PublicQueryEntry = (typeof PUBLIC_QUERY_ENTRIES)[number];

export const PUBLIC_QUERY_SOURCE_PATHS = {
  architecture: 'src/queries/graph/architecture.ts',
  code: 'src/queries/navigation/code.ts',
  dead: 'src/queries/cleanup/dead.ts',
  health: 'src/queries/health/health.ts',
  index: 'src/queries/index.ts',
  map: 'src/queries/map/map.ts',
  refs: 'src/queries/navigation/refs.ts',
  review: 'src/queries/health/review.ts',
  similar: 'src/queries/health/similar.ts',
  trace: 'src/queries/navigation/trace.ts',
} as const satisfies Record<PublicQueryEntry, string>;
