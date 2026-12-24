/** Whether a path is what a pattern names: a file, a folder with everything below it, `folder/*` or `folder/**`. */
export function matchesPathGlob(pattern: string, relativePath: string): boolean {
  const normalizedPattern = normalizePathGlobValue(pattern);
  const normalizedPath = normalizePathGlobValue(relativePath);

  if (normalizedPattern.endsWith('/**')) {
    const prefix = normalizedPattern.slice(0, -3);
    return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`);
  }
  if (normalizedPattern.endsWith('/*')) {
    const prefix = normalizedPattern.slice(0, -2);
    if (!normalizedPath.startsWith(`${prefix}/`)) return false;
    const rest = normalizedPath.slice(prefix.length + 1);
    return rest.length > 0 && !rest.includes('/');
  }
  if (normalizedPattern === '**') return true;
  if (normalizedPattern === '*') return normalizedPath.length > 0 && !normalizedPath.includes('/');
  return normalizedPattern === normalizedPath || normalizedPath.startsWith(`${normalizedPattern}/`);
}

/** Most paths are written the usual way already, and this runs for every file and pattern. */
const normalizePathGlobValue = (path: string): string =>
  path.includes('\\') || path.startsWith('./') || path.endsWith('/')
    ? path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    : path;
