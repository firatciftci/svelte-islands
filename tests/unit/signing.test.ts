import { describe, expect, it, vi } from "vitest";

async function fresh() {
  vi.resetModules();
  return import("#lib/signing.js");
}

describe("signing", () => {
  it("reads back what it signed, with a random key by default", async () => {
    const { isKeyRandom, signed, verified } = await fresh();
    expect(isKeyRandom()).toBe(true);
    expect(verified(signed('{"r":"cart"}'))).toBe('{"r":"cart"}');
  });

  it("refuses a token that was changed or has no signature", async () => {
    const { signed, verified } = await fresh();
    const [payload, signature] = signed("cart").split(".", 2);
    expect(verified(`${payload ?? ""}x.${signature ?? ""}`)).toBeNull();
    expect(
      verified(`${payload ?? ""}.${signature?.slice(1) ?? ""}`),
    ).toBeNull();
    expect(verified(payload ?? "")).toBeNull();
  });

  it("signs with the first key and accepts the older ones while they rotate", async () => {
    const older = await fresh();
    older.useKeys(["old key"]);
    const token = older.signed("cart");
    const rotated = await fresh();
    rotated.useKeys(["new key", "old key"]);
    expect(rotated.isKeyRandom()).toBe(false);
    expect(rotated.verified(token)).toBe("cart");
    const next = await fresh();
    next.useKeys(["new key"]);
    expect(next.verified(token)).toBeNull();
    expect(next.verified(rotated.signed("cart"))).toBe("cart");
  });

  it("keeps its key when it's given none", async () => {
    const { isKeyRandom, signed, useKeys, verified } = await fresh();
    const token = signed("cart");
    useKeys([]);
    expect(isKeyRandom()).toBe(true);
    expect(verified(token)).toBe("cart");
  });
});
