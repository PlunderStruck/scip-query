import { normalizePathSeparators as normalizePath } from './path-normalization.js';

/**
 * A file kind is a source-path role distinguished by the convention that
 * makes a file an executable boundary, re-export surface, worker, test, or
 * ordinary implementation. It is intentionally derived from paths alone.
 */
type FileKind = 'entry' | 'barrel' | 'worker' | 'test' | 'source';

const KNOWN = new Map<string, FileKind>();

/** Classify a source path by its structural role without consulting project state. */
export function classifyFile(file: string): FileKind {
  const known = KNOWN.get(file);
  if (known) return known;
  const kind = kindOf(normalizePath(file));
  KNOWN.set(file, kind);
  return kind;
}

function kindOf(normalized: string): FileKind {
  if (matchesTestPattern(normalized)) return 'test';
  if (isWorkerPath(normalized)) return 'worker';
  if (isStructuralEntryPath(normalized)) return 'entry';
  if (isBarrelPath(normalized)) return 'barrel';
  return 'source';
}

const TEST_PATH_PATTERNS = [
  /(?:^|\/)(?:e2e|cypress|playwright)\//i,
  // Also `pay.e2e-spec.ts` and `pay.integration-test.ts`.
  /\.(?:[a-z0-9]+-)?(?:test|spec|test-d|bench)\.[a-z0-9]+$/i,
  /(?:^|\/)(?:_)?test_[^/]+$/i,
  /(?:^|\/)spec_[^/]+$/i,
  /(?:^|\/)[^/]+_test\.[a-z0-9]+$/i,
  /(?:^|\/)[^/]+_tests\.rs$/i,
  /(?:^|\/)tests\.rs$/i,
  /(?:^|\/)[^/]+_spec\.[a-z0-9]+$/i,
  /(?:^|\/)__(?:tests|tests_dts|testfixtures|fixtures|mocks|stories|benchmarks)__\//i,
  /(?:^|\/)test\//i,
  /(?:^|\/)tests\//i,
  /(?:^|\/)test-support\//i,
  /(?:^|\/)test-utils\//i,
  /(?:^|\/)testing\//i,
];

function matchesTestPattern(normalized: string): boolean {
  return TEST_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

function isWorkerPath(normalized: string): boolean {
  return /(?:^|\/)[^/]*worker\.(?:ts|tsx|js|mjs|cjs|rs|py|go)$/.test(normalized);
}

const ENTRY_BASENAMES = new Set([
  'cli.ts',
  'cli.js',
  'postinstall.ts',
  'postinstall.js',
  'main.ts',
  'main.js',
  'main.rs',
  'main.go',
  'main.py',
  'build.rs',
  'lib.rs',
]);

function isStructuralEntryPath(normalized: string): boolean {
  const segments = normalized.split('/');
  const basename = segments[segments.length - 1] ?? normalized;

  if (ENTRY_BASENAMES.has(basename)) return true;

  if (/\bsrc\/bin\/[^/]+\.rs$/.test(normalized)) return true;
  if (/(?:^|\/)examples\/[^/]+\.rs$/.test(normalized)) return true;
  if (/(?:^|\/)tests\/[^/]+\.rs$/.test(normalized)) return true;
  if (/(?:^|\/)benches\/[^/]+\.rs$/.test(normalized)) return true;

  if (basename === 'index.ts' || basename === 'index.js') {
    if (/(?:^|\/)(?:apps|services)\/[^/]+\/src\/index\.(?:ts|js)$/.test(normalized)) return true;
    return segments.length <= 2;
  }

  return false;
}

function isBarrelPath(normalized: string): boolean {
  return (
    normalized === 'index.ts' ||
    normalized === 'index.js' ||
    normalized.endsWith('/index.ts') ||
    normalized.endsWith('/index.js') ||
    normalized.endsWith('/mod.rs') ||
    normalized.endsWith('/__init__.py')
  );
}
