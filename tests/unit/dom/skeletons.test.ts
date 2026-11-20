import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Part } from "#lib/part.js";
import { sized } from "#lib/sizes.js";

const SAVED = "svelte-islands:skeletons";

async function fresh() {
  vi.resetModules();
  return import("#lib/runtime.js");
}

function store(entries: Record<string, unknown>) {
  localStorage.setItem(SAVED, JSON.stringify(entries));
}

function sheet(css: string) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}

function island(hash: string, shell: string, isOlder = false) {
  document.body.innerHTML = `<div data-island="${hash}" data-island-state="client"><div class="island-shell"${isOlder ? " data-island-older" : ""}>${shell}</div></div>`;
  return document.querySelector<HTMLElement>(".island-shell");
}

beforeEach(() => {
  localStorage.clear();
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.stubGlobal("requestAnimationFrame", () => 1);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("skeletonOf", () => {
  it("finds a saved skeleton in the part's size bucket, or the nearest one", async () => {
    store({ [sized("cart", 1500)]: ['<p class="list"></p>', "test"] });
    const { skeletonOf } = await fresh();
    expect(skeletonOf("cart", 1500)).toBe('<p class="list"></p>');
    expect(skeletonOf("cart", 6000)).toBe('<p class="list"></p>');
    expect(skeletonOf("cart")).toBeNull();
    expect(skeletonOf("menu", 1500)).toBeNull();
  });

  it("prefers the skeleton of a part about as big", async () => {
    store({
      [sized("cart", 300)]: ["<p>small</p>", "test"],
      [sized("cart", 40_000)]: ["<p>big</p>", "test"],
    });
    const { skeletonOf } = await fresh();
    expect(skeletonOf("cart", 50_000)).toBe("<p>big</p>");
    expect(skeletonOf("cart", 200)).toBe("<p>small</p>");
  });

  it("keeps a skeleton from an older build while its styles are still on the page", async () => {
    sheet(".list.svelte-1abc2de { gap: 1rem }");
    store({
      [sized("cart", 1500)]: ['<p class="list svelte-1abc2de"></p>', "old"],
    });
    const { skeletonOf } = await fresh();
    expect(skeletonOf("cart", 1500)).toBe(
      '<p class="list svelte-1abc2de"></p>',
    );
  });

  it("drops a skeleton from an older build whose styles changed", async () => {
    sheet(".list.svelte-1abc2de { gap: 1rem }");
    store({
      [sized("cart", 1500)]: ['<p class="list svelte-0ld0ne"></p>', "old"],
    });
    const { skeletonOf } = await fresh();
    expect(skeletonOf("cart", 1500)).toBeNull();
  });

  it("trusts a skeleton from this build without checking", async () => {
    store({ [sized("cart", 1500)]: ['<p class="svelte-n0tyet"></p>', "test"] });
    const { skeletonOf } = await fresh();
    expect(skeletonOf("cart", 1500)).toBe('<p class="svelte-n0tyet"></p>');
  });

  it("ignores entries it can't read", async () => {
    store({
      cart: "<p>plain</p>",
      menu: [1, 2],
      [sized("tabs", 10)]: ["<p></p>"],
    });
    const { skeletonOf } = await fresh();
    expect(skeletonOf("cart")).toBeNull();
    expect(skeletonOf("menu")).toBeNull();
    expect(skeletonOf("tabs", 10)).toBeNull();
    localStorage.setItem(SAVED, "{broken");
    expect((await fresh()).skeletonOf("cart")).toBeNull();
  });
});

describe("skeletons from the server", () => {
  it("marks the server's older skeletons, so they're checked before use", async () => {
    sheet(".a.svelte-1abc2de {}");
    vi.stubGlobal("requestIdleCallback", (run: () => void) => {
      run();
      return 1;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          shapes: {
            [sized("cart", 10)]: '<p class="svelte-0ld0ne"></p>',
            [sized("menu", 10)]: '<p class="a svelte-1abc2de"></p>',
            [sized("tabs", 10)]: '<p class="svelte-n0tyet"></p>',
          },
          older: [sized("cart", 10), sized("menu", 10)],
        }),
      ),
    );
    const { boot, skeletonOf } = await fresh();
    boot();
    await vi.waitFor(() => {
      expect(skeletonOf("tabs", 10)).not.toBeNull();
    });
    expect(skeletonOf("cart", 10)).toBeNull();
    expect(skeletonOf("menu", 10)).toBe('<p class="a svelte-1abc2de"></p>');
  });
});

describe("claiming a server skeleton", () => {
  const part = new Part({
    name: "cart",
    hash: "cart-hash",
    source: "/",
    bytes: 1500,
  });

  it("learns the skeleton the server sent", async () => {
    island(part.hash, '<p class="list"></p>');
    const { claim, skeletonOf } = await fresh();
    expect(claim(part, "cart")).not.toBeNull();
    expect(skeletonOf("cart", 1500)).toBe('<p class="list"></p>');
  });

  it("swaps an older skeleton whose styles changed for one that fits", async () => {
    store({ [sized("cart", 1500)]: ['<p class="list"></p>', "test"] });
    const shell = island(part.hash, '<p class="svelte-0ld0ne"></p>', true);
    const { claim } = await fresh();
    claim(part, "cart");
    expect(shell?.getHTML()).toBe('<p class="list"></p>');
    expect(shell?.hasAttribute("data-island-older")).toBe(false);
  });

  it("shows placeholder bars when no skeleton fits", async () => {
    const shell = island(part.hash, '<p class="svelte-0ld0ne"></p>', true);
    const { claim } = await fresh();
    claim(part, "cart");
    expect(shell?.querySelector(":scope > .island-fallback")).not.toBeNull();
  });

  it("keeps an older skeleton whose styles are still on the page", async () => {
    sheet(".list.svelte-1abc2de {}");
    const shell = island(
      part.hash,
      '<p class="list svelte-1abc2de"></p>',
      true,
    );
    const { claim } = await fresh();
    claim(part, "cart");
    expect(shell?.getHTML()).toBe('<p class="list svelte-1abc2de"></p>');
  });
});

describe("fallback", () => {
  it("reserves the room it's given", async () => {
    const { fallback } = await fresh();
    expect(fallback(100, "12rem")).toContain('style="block-size:12rem"');
  });

  it("can't be broken out of", async () => {
    const { fallback } = await fresh();
    const html = fallback(100, '1px;background:red" onclick="x()"><img>');
    expect(html).not.toContain(";background");
    expect(html).not.toContain('" onclick');
    expect(html).not.toContain("<img");
  });
});
