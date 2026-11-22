import { describe, expect, it } from "vitest";
import { nearest, sized } from "#lib/sizes.js";

describe("sized", () => {
  it("keeps the key alone when the size isn't known", () => {
    expect(sized("cart", null)).toBe("cart");
  });

  it("puts parts within a doubling of each other in one bucket", () => {
    expect(sized("cart", 1024)).toBe(sized("cart", 2047));
    expect(sized("cart", 1024)).not.toBe(sized("cart", 2048));
  });

  it("gives tiny and empty parts a bucket", () => {
    expect(sized("cart", 0)).toBe(sized("cart", 1));
  });
});

describe("nearest", () => {
  function lookup(keys: Array<string>) {
    const known = new Map(keys.map((key) => [key, key]));
    return (key: string) => known.get(key);
  }

  it("finds the part's own bucket first", () => {
    const get = lookup([sized("cart", 4096), sized("cart", 8192)]);
    expect(nearest(get, "cart", 8200)).toBe(sized("cart", 8192));
  });

  it("prefers the smaller of two buckets the same distance away", () => {
    const get = lookup([sized("cart", 2048), sized("cart", 8192)]);
    expect(nearest(get, "cart", 4096)).toBe(sized("cart", 2048));
  });

  it("takes a bigger bucket when there's no smaller one", () => {
    const get = lookup([sized("cart", 65_536)]);
    expect(nearest(get, "cart", 100)).toBe(sized("cart", 65_536));
  });

  it("falls back to the key without a size", () => {
    expect(nearest(lookup(["cart"]), "cart", 4096)).toBe("cart");
    expect(nearest(lookup(["cart"]), "cart", null)).toBe("cart");
  });

  it("finds a sized entry for a lookup without a size, so every name is shared", () => {
    const get = lookup([sized("cart", 100), sized("cart", 1500)]);
    expect(nearest(get, "cart", null)).toBe(sized("cart", 1500));
    expect(nearest(lookup(["cart", sized("cart", 1500)]), "cart", null)).toBe(
      "cart",
    );
  });

  it("never mixes up two keys", () => {
    expect(nearest(lookup([sized("menu", 4096)]), "cart", 4096)).toBe(
      undefined,
    );
  });
});
