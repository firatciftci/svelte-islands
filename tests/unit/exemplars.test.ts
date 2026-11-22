import { afterEach, describe, expect, it, vi } from "vitest";
import type { Store } from "#lib/stores.js";
import { exemplarStore } from "#lib/exemplars.js";
import { sized } from "#lib/sizes.js";

const ROW = '<ul><li class="row">Harbor departures</li></ul>';

function made(entries: Record<string, string> = {}) {
  const kept = new Map(Object.entries(entries));
  const written = new Map<string, string>();
  const store: Store = {
    get: async (key) => kept.get(key) ?? null,
    set: async (key, text) => kept.set(key, text),
  };
  const skeletons = exemplarStore({
    store: () => store,
    write: (key, text) => {
      written.set(key, text);
    },
  });
  return { kept, written, skeletons };
}

async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("learning a skeleton", () => {
  it("learns a part's own skeleton and writes it for the name", async () => {
    const { kept, written, skeletons } = made();
    const found = skeletons.learn("rows", "rows", () => ROW, 4096);
    expect(found).toMatchObject({ isBorrowed: false });
    expect(found?.html).not.toBe("");
    expect(JSON.parse(written.get("skeletons:rows") ?? "{}")).toHaveProperty(
      sized("rows", 4096),
    );
    await settled();
    expect(kept.get("skeleton-names")).toBe('["rows"]');
  });

  it("renders again only once the skeleton is old", () => {
    vi.useFakeTimers();
    const { skeletons } = made();
    const html = vi.fn(() => ROW);
    skeletons.learn("rows", "rows", html);
    skeletons.learn("rows", "rows", html);
    expect(html).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(10 * 60_000);
    skeletons.learn("rows", "rows", html);
    expect(html).toHaveBeenCalledTimes(2);
  });

  it("borrows the nearest size when the part can't be drawn", () => {
    const { skeletons } = made();
    skeletons.learn("rows", "rows", () => ROW, 4096);
    expect(skeletons.learn("rows", "rows", () => null, 9000)).toMatchObject({
      isBorrowed: true,
    });
    expect(
      skeletons.learn("rows", "rows", () => '<div class="island-fallback">'),
    ).toMatchObject({ isBorrowed: true });
  });

  it("finds a shape for a name, borrowed unless it's the unsized one", () => {
    const { skeletons } = made();
    expect(skeletons.shape("rows")).toBeNull();
    skeletons.learn("rows", "rows", () => ROW, 4096);
    expect(skeletons.shape("rows")).toMatchObject({ isBorrowed: true });
    skeletons.learn("rows", "rows", () => ROW);
    expect(skeletons.shape("rows")).toMatchObject({ isBorrowed: false });
  });
});

describe("recalling skeletons", () => {
  it("reads every stored name once, and marks the ones from another build", async () => {
    const { skeletons } = made({
      "skeleton-names": '["rows"]',
      "skeletons:rows": JSON.stringify({
        rows: { html: "<i></i>", version: "older" },
      }),
    });
    expect(await skeletons.shapes()).toStrictEqual({
      shapes: { rows: "<i></i>" },
      older: ["rows"],
    });
    expect(skeletons.shape("rows")).toStrictEqual({
      html: "<i></i>",
      isBorrowed: true,
    });
  });

  it("keeps what it learned over what it recalls", async () => {
    const { skeletons } = made({
      "skeletons:rows": JSON.stringify({
        rows: { html: "<i></i>", version: "older" },
      }),
    });
    const found = skeletons.learn("rows", "rows", () => ROW);
    await skeletons.recall("rows");
    expect(skeletons.shape("rows")).toStrictEqual(found);
  });

  it("tries again after a broken entry", async () => {
    const { kept, skeletons } = made({ "skeletons:rows": "{" });
    await skeletons.recall("rows");
    kept.set(
      "skeletons:rows",
      JSON.stringify({ rows: { html: "<i></i>", version: "test" } }),
    );
    await skeletons.recall("rows");
    expect(skeletons.shape("rows")).toStrictEqual({
      html: "<i></i>",
      isBorrowed: false,
    });
  });
});

describe("outlining a page", () => {
  it("outlines each page once", () => {
    const { skeletons } = made();
    const html = vi.fn(() => "<h1>Harbor</h1><p>Departures today</p>");
    const first = skeletons.outlined("a:/", html, "/");
    expect(skeletons.outlined("a:/", html, "/")).toBe(first);
    expect(html).toHaveBeenCalledOnce();
  });

  it("stops trying a view that keeps coming back empty, for a while", () => {
    vi.useFakeTimers();
    const { skeletons } = made();
    const html = vi.fn(() => "");
    for (const at of [1, 2, 3, 4]) {
      skeletons.outlined(`a:/${String(at)}`, html, "/");
    }
    expect(html).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(10 * 60_000);
    skeletons.outlined("a:/5", html, "/");
    expect(html).toHaveBeenCalledTimes(4);
  });
});
