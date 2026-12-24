import { dirname } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The installed scip-query package version that produced persistent artifacts. */
const packageInfo = loadCliPackageInfo();
export const cliVersion = packageInfo.version;
export const cliPackageRoot = packageInfo.path ? dirname(packageInfo.path) : null;

function loadCliPackageInfo(): { version: string; path?: string } {
  for (const path of ['../package.json', '../../package.json']) {
    try {
      const info = require(path) as { name?: string; version?: string };
      if (info.name === 'scip-query' && typeof info.version === 'string') {
        return { version: info.version, path: require.resolve(path) };
      }
    } catch {
      // Source modules live in src/platform; bundled modules live in dist.
    }
  }
  return { version: '0.0.0' };
}
