import { bound } from "./lru.js";

const WARNINGS = 256;

const warned = new Set<string>();

export function warnOnce(key: string, log: () => void) {
  if (warned.has(key)) {
    return;
  }
  warned.add(key);
  bound(warned, WARNINGS);
  log();
}
