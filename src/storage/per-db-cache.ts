import type { ScipDatabase } from './db.js';

/** What is computed about an open index once and forgotten with it. */
interface PerDbCache<K, V> {
  get(db: ScipDatabase, key: K, compute: () => V): V;
  has(db: ScipDatabase, key: K): boolean;
}

/** `mostEntries` bounds the memory of large values. Those computed longest ago go first. */
export function createPerDbCache<K, V>(mostEntries = Number.POSITIVE_INFINITY): PerDbCache<K, V> {
  const caches = createPerDbValue<Map<K, V>>();
  const entriesOf = (db: ScipDatabase): Map<K, V> => caches.get(db, () => new Map());
  return {
    get(db, key, compute) {
      const entries = entriesOf(db);
      if (entries.has(key)) return entries.get(key)!;
      const value = compute();
      entries.set(key, value);
      if (entries.size > mostEntries) entries.delete(entries.keys().next().value!);
      return value;
    },
    has: (db, key) => entriesOf(db).has(key),
  };
}

interface PerDbValue<V> {
  get(db: ScipDatabase, compute: () => V): V;
}

export function createPerDbValue<V>(): PerDbValue<V> {
  const values = new WeakMap<ScipDatabase, { value: V }>();
  return {
    get(db, compute) {
      let known = values.get(db);
      if (!known) {
        known = { value: compute() };
        values.set(db, known);
      }
      return known.value;
    },
  };
}
