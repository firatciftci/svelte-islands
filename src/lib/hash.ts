import { createHash } from "node:crypto";

export function hash(text: string, length: number) {
  return createHash("sha256").update(text).digest("base64url").slice(0, length);
}
