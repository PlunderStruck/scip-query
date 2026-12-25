/** Collect values into insertion-ordered buckets by a derived key. */
export function groupBy<T, Key>(values: Iterable<T>, keyFor: (value: T) => Key): Map<Key, T[]> {
  const grouped = new Map<Key, T[]>();
  for (const value of values) {
    const key = keyFor(value);
    const bucket = grouped.get(key) ?? [];
    bucket.push(value);
    grouped.set(key, bucket);
  }
  return grouped;
}
