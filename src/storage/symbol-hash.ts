/**
 * What `global_symbols.hash` holds: the 32-bit FNV-1a hash of a symbol's UTF-16
 * units. The engine works it out the same way.
 */
export function symbolHash(symbol: string): number {
  let hash = 0x811c9dc5;
  for (let at = 0; at < symbol.length; at++) hash = Math.imul(hash ^ symbol.charCodeAt(at), 0x01000193);
  return hash >>> 0;
}
