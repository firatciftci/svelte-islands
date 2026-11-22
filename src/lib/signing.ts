import { Buffer } from "node:buffer";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const keys: {
  sign: Buffer | null;
  accepted: Array<Buffer>;
  isRandom: boolean;
} = { sign: null, accepted: [], isRandom: true };

export function useKeys(given: Array<string>) {
  if (given.length === 0) {
    return;
  }
  keys.accepted = given.map((each) => Buffer.from(each, "utf8"));
  keys.sign = keys.accepted[0] ?? null;
  keys.isRandom = false;
}

export function isKeyRandom() {
  return keys.isRandom;
}

function signingKey() {
  if (keys.sign == null) {
    keys.sign = randomBytes(32);
    keys.accepted = [keys.sign];
  }
  return keys.sign;
}

export function signed(text: string) {
  const payload = Buffer.from(text, "utf8").toString("base64url");
  const signature = createHmac("sha256", signingKey())
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

export function verified(token: string) {
  const dot = token.lastIndexOf(".");
  if (dot === -1) {
    return null;
  }
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  for (const key of keys.accepted) {
    const expected = createHmac("sha256", key).update(payload).digest();
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return Buffer.from(payload, "base64url").toString("utf8");
    }
  }
  return null;
}
