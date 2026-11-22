export function bound<K>(
  kept: { size: number; keys: () => Iterable<K>; delete: (key: K) => boolean },
  most: number,
) {
  for (const oldest of kept.keys()) {
    if (kept.size <= most) {
      break;
    }
    kept.delete(oldest);
  }
}

export function weighed<V>(
  weigh: (key: string, value: V) => number,
  limit: () => number,
) {
  const kept = new Map<string, V>();
  let total = 0;
  const drop = (key: string) => {
    const found = kept.get(key);
    if (found !== undefined) {
      kept.delete(key);
      total -= weigh(key, found);
    }
  };
  return {
    get: (key: string) => kept.get(key),
    delete: drop,
    total: () => total,
    set(key: string, value: V) {
      drop(key);
      kept.set(key, value);
      total += weigh(key, value);
      for (const [oldest, found] of kept) {
        if (total <= limit()) {
          break;
        }
        kept.delete(oldest);
        total -= weigh(oldest, found);
      }
    },
  };
}
