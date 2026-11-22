import { describe, expect, it } from "vitest";
import { bound, weighed } from "#lib/lru.js";

describe("bound", () => {
  it("drops the oldest entries past the limit", () => {
    const kept = new Map([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    bound(kept, 2);
    expect(kept.keys().toArray()).toStrictEqual(["b", "c"]);
    const seen = new Set(["a", "b"]);
    bound(seen, 5);
    expect([...seen]).toStrictEqual(["a", "b"]);
  });
});

describe("weighed", () => {
  function sized(limit: number) {
    const state = { limit };
    return {
      state,
      kept: weighed<string>(
        (key, text) => key.length + text.length,
        () => state.limit,
      ),
    };
  }

  it("drops the least recently set entries once the total passes the limit", () => {
    const { kept } = sized(10);
    for (const key of ["a", "b", "a", "c"]) {
      kept.set(key, "1234");
    }
    expect(kept.get("b")).toBeUndefined();
    expect(kept.get("a")).toBe("1234");
    expect(kept.total()).toBe(10);
  });

  it("counts a replaced entry once, at its new weight", () => {
    const { kept } = sized(100);
    for (const text of ["12345678", "12"]) {
      kept.set("a", text);
    }
    expect(kept.total()).toBe(3);
    kept.delete("a");
    kept.delete("a");
    expect(kept.total()).toBe(0);
  });

  it("reads its limit each time, so it can grow without bound for a while", () => {
    const { kept, state } = sized(Infinity);
    kept.set("a", "x".repeat(50));
    kept.set("b", "x".repeat(50));
    expect(kept.total()).toBe(102);
    state.limit = 60;
    kept.set("c", "x");
    expect(kept.get("a")).toBeUndefined();
    expect(kept.get("b")).toBeDefined();
  });
});
