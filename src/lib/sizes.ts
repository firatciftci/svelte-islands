const SEPARATOR = "\u{1F}";
const REACH = 40;
const TYPICAL = 10;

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
  const size = bytes == null ? TYPICAL : sizeOf(bytes);
  let found = bytes == null ? get(key) : undefined;
  for (let step = 0; found === undefined && step <= REACH; step++) {
    found =
      get(`${key}${SEPARATOR}${String(size - step)}`) ??
      (step === 0
        ? undefined
        : get(`${key}${SEPARATOR}${String(size + step)}`));
  }
  return found ?? get(key);
}
