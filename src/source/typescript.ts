import { createRequire } from 'node:module';
import type TypeScript from 'typescript';

/**
 * The TypeScript compiler. Loading it takes longer than most commands do, so
 * this stays unset until {@link loadTypeScript} runs. Whoever creates syntax
 * nodes calls it; code that receives nodes can rely on it.
 */
export let ts: typeof TypeScript;

export function loadTypeScript(): typeof TypeScript {
  ts ??= createRequire(import.meta.url)('typescript') as typeof TypeScript;
  return ts;
}
