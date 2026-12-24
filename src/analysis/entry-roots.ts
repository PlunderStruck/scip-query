import type { ScipQueryConfig } from '../domain/types.js';
import { compileBoundedRegExp } from '../domain/bounded-regexp.js';

/** What the `entryRoots` of `.scipquery.json` says something out of sight uses. */
export interface EntryRoots {
  hasFile(file: string): boolean;
  /** Takes a symbol as the index writes it. */
  hasSymbol(symbol: string): boolean;
  /** Whether it names anything smaller than a file. */
  namesSymbols: boolean;
}

export function entryRoots({ entryRoots: roots = {} }: Pick<ScipQueryConfig, 'entryRoots'>): EntryRoots {
  const { files = [], pathPrefixes = [], symbolPatterns = [], qualifiedVars = [] } = roots;
  const patterns = symbolPatterns.map((pattern, at) =>
    compileBoundedRegExp(pattern, `entryRoots.symbolPatterns[${at}]`),
  );
  const variables = qualifiedVars.flatMap((name) => {
    const slash = name.lastIndexOf('/');
    const symbol = `${written(name.slice(0, slash))}/${written(name.slice(slash + 1))}`;
    return [`${symbol}.`, `${symbol}().`];
  });
  return {
    hasFile: (file) => files.includes(file) || pathPrefixes.some((prefix) => file.startsWith(prefix)),
    hasSymbol: (symbol) =>
      patterns.some((pattern) => pattern.test(symbol)) || variables.some((variable) => symbol.endsWith(variable)),
    namesSymbols: patterns.length + variables.length > 0,
  };
}

/** A name as symbols write it: in backticks when it holds anything unusual. */
const written = (name: string): string => (/^[\w$+-]+$/.test(name) ? name : `\`${name.replaceAll('`', '``')}\``);
