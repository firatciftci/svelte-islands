const SEPARATOR = "\u{1F}";

const REACH = 40;

function sizeOf(bytes: number) {
  return bytes > 1 ? Math.floor(Math.log2(bytes)) : 0;
}

export function sized(key: string, bytes: number | null) {
  return bytes == null ? key : `${key}${SEPARATOR}${String(sizeOf(bytes))}`;
}

export function nearest<T>(
  get: (key: string) => T | undefined,
  key: string,
  bytes: number | null,
): T | undefined {
  if (bytes == null) {
    return get(key);
  }
  const size = sizeOf(bytes);
  for (let step = 0; step <= REACH; step++) {
    const found =
      get(`${key}${SEPARATOR}${String(size - step)}`) ??
      (step === 0
        ? undefined
        : get(`${key}${SEPARATOR}${String(size + step)}`));
    if (found !== undefined) {
      return found;
    }
  }
  return get(key);
}
