/**
 * Single source of truth for the published query surface.
 *
 * One name list drives all three published-surface artifacts that previously
 * had to be hand-synchronized: the tsup build entries (tsup.config.ts), the
 * package.json `./queries/*` subpath exports, and the contract test that
 * checks them (tests/cli-contract.test.ts).
 *
 * Query source paths are intentionally separate from published names. The
 * package contract remains `scip-query/queries/<name>` even when the source
 * implementation lives in a domain folder under src/queries/.
 */

/** Query modules published as `scip-query/queries/<name>` subpath exports. */
export const PUBLIC_QUERY_ENTRIES = [
  'review',
  'affected',
  'architecture',
  'call-graph',
  'cleanup-plan',
  'co-change',
  'code',
  'cycles',
  'dead',
  'deps',
  'diff-impact',
  'health',
  'index',
  'outline',
  'context',
  'refs',
  'similar',
  'system',
] as const;

export type PublicQueryEntry = (typeof PUBLIC_QUERY_ENTRIES)[number];

export const PUBLIC_QUERY_SOURCE_PATHS = {
  review: 'src/queries/health/review.ts',
  affected: 'src/queries/graph/affected.ts',
  architecture: 'src/queries/graph/architecture.ts',
  'call-graph': 'src/queries/navigation/call-graph.ts',
  'cleanup-plan': 'src/queries/cleanup/cleanup-plan.ts',
  'co-change': 'src/queries/cleanup/co-change.ts',
  code: 'src/queries/navigation/code.ts',
  cycles: 'src/queries/graph/cycles.ts',
  dead: 'src/queries/cleanup/dead.ts',
  deps: 'src/queries/navigation/deps.ts',
  'diff-impact': 'src/queries/impact/diff-impact.ts',
  health: 'src/queries/health/health.ts',
  index: 'src/queries/index.ts',
  outline: 'src/queries/navigation/outline.ts',
  context: 'src/queries/impact/context.ts',
  refs: 'src/queries/navigation/refs.ts',
  similar: 'src/queries/health/similar.ts',
  system: 'src/queries/navigation/system.ts',
} as const satisfies Record<PublicQueryEntry, string>;
