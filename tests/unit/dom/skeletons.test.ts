import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Part } from "#lib/part.js";
import { sized } from "#lib/sizes.js";

const SAVED = "svelte-islands:skeletons";

async function fresh() {
  vi.resetModules();
  const [runtime, store] = await Promise.all([
    import("#lib/runtime.js"),
    import("#lib/skeletons.js"),
  ]);
  return { ...runtime, ...store };
}

function store(entries: Record<string, unknown>) {
  localStorage.setItem(SAVED, JSON.stringify(entries));
}

function sheet(css: string) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}

function island(hash: string, shell: string, isBorrowed = false) {
  document.body.innerHTML = `<div data-island="${hash}" data-island-state="client"><div class="island-shell"${isBorrowed ? " data-island-borrowed" : ""}>${shell}</div></div>`;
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

describe("shellOf", () => {
  it("finds a saved skeleton in the part's size bucket, or the nearest one", async () => {
    store({ [sized("cart", 1500)]: ['<p class="list"></p>', "test"] });
    const { shellOf } = await fresh();
    expect(shellOf("cart", 1500)).toBe('<p class="list"></p>');
    expect(shellOf("cart", 6000)).toBe('<p class="list"></p>');
    expect(shellOf("menu", 1500)).toContain("island-fallback");
  });

  it("shares a name between islands and regions without a size, both ways", async () => {
    store({ [sized("cart", 1500)]: ['<p class="island"></p>', "test"] });
    const { shellOf } = await fresh();
    expect(shellOf("cart", null)).toBe('<p class="island"></p>');
    store({ cart: ['<p class="region"></p>', "test"] });
    expect((await fresh()).shellOf("cart", 1500)).toBe(
      '<p class="region"></p>',
    );
  });

  it("prefers the skeleton of a part about as big", async () => {
    store({
      [sized("cart", 300)]: ["<p>small</p>", "test"],
      [sized("cart", 40_000)]: ["<p>big</p>", "test"],
    });
    const { shellOf } = await fresh();
    expect(shellOf("cart", 50_000)).toBe("<p>big</p>");
    expect(shellOf("cart", 200)).toBe("<p>small</p>");
  });

  it("keeps a skeleton from an older build while its styles are still on the page", async () => {
    sheet(".list.svelte-1abc2de { gap: 1rem }");
    store({
      [sized("cart", 1500)]: ['<p class="list svelte-1abc2de"></p>', "old"],
    });
    const { shellOf } = await fresh();
    expect(shellOf("cart", 1500)).toBe('<p class="list svelte-1abc2de"></p>');
  });

  it("drops a skeleton from an older build whose styles changed", async () => {
    sheet(".list.svelte-1abc2de { gap: 1rem }");
    store({
      [sized("cart", 1500)]: ['<p class="list svelte-0ld0ne"></p>', "old"],
    });
    const { shellOf } = await fresh();
    expect(shellOf("cart", 1500)).toContain("island-fallback");
  });

  it("trusts a skeleton from this build without checking", async () => {
    store({ [sized("cart", 1500)]: ['<p class="svelte-n0tyet"></p>', "test"] });
    const { shellOf } = await fresh();
    expect(shellOf("cart", 1500)).toBe('<p class="svelte-n0tyet"></p>');
  });

  it("ignores entries it can't read", async () => {
    store({
      cart: "<p>plain</p>",
      menu: [1, 2],
      [sized("tabs", 10)]: ["<p></p>"],
    });
    const { shellOf } = await fresh();
    expect(shellOf("cart", null)).toContain("island-fallback");
    expect(shellOf("menu", null)).toContain("island-fallback");
    expect(shellOf("tabs", 10)).toContain("island-fallback");
    localStorage.setItem(SAVED, "{broken");
    expect((await fresh()).shellOf("cart", null)).toContain("island-fallback");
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
    const { boot, shellOf } = await fresh();
    boot();
    await vi.waitFor(() => {
      expect(shellOf("tabs", 10)).not.toContain("island-fallback");
    });
    expect(shellOf("cart", 10)).toContain("island-fallback");
    expect(shellOf("menu", 10)).toBe('<p class="a svelte-1abc2de"></p>');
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
    const { claim, shellOf } = await fresh();
    expect(claim(part, "cart")).not.toBeNull();
    expect(shellOf("cart", 1500)).toBe('<p class="list"></p>');
  });

  it("swaps an older skeleton whose styles changed for one that fits", async () => {
    store({ [sized("cart", 1500)]: ['<p class="list"></p>', "test"] });
    const shell = island(part.hash, '<p class="svelte-0ld0ne"></p>', true);
    const { claim } = await fresh();
    claim(part, "cart");
    expect(shell?.getHTML()).toBe('<p class="list"></p>');
    expect(shell?.hasAttribute("data-island-borrowed")).toBe(false);
  });

  it("keeps the room it reserves when an older skeleton can't be used", async () => {
    const shell = island(part.hash, '<p class="svelte-0ld0ne"></p>', true);
    const { claim } = await fresh();
    claim(part, "cart", "12rem");
    expect(shell?.getHTML()).toContain("block-size:12rem");
  });

  it("shows a borrowed skeleton without taking it as its own", async () => {
    island(part.hash, '<p class="list"></p>', true);
    const { claim, shellOf } = await fresh();
    claim(part, "cart");
    expect(shellOf("cart", 1500)).toContain("island-fallback");
  });

  it("swaps the server's placeholder for a skeleton this browser learned", async () => {
    store({ [sized("cart", 1500)]: ['<p class="list"></p>', "test"] });
    const shell = island(
      part.hash,
      '<div class="island-fallback"><span class="island-bone"></span></div>',
    );
    const { claim } = await fresh();
    claim(part, "cart");
    expect(shell?.getHTML()).toBe('<p class="list"></p>');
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

describe("an older skeleton's styles", () => {
  function shellWith(html: string) {
    document.body.innerHTML = `<div class="island-shell" data-island-borrowed>${html}</div>`;
    return document.querySelector<HTMLElement>(".island-shell");
  }

  async function kept(html: string) {
    const { settleShell } = await import("#lib/skeletons.js");
    const shell = shellWith(html);
    if (shell != null) {
      settleShell(shell, "card", null);
    }
    return shell?.getHTML() === html;
  }

  it("aren't needed without scoped classes", async () => {
    vi.resetModules();
    expect(await kept('<div class="card"><p></p></div>')).toBe(true);
  });

  it("are found in nested rules", async () => {
    vi.resetModules();
    sheet(".card.svelte-1abc2de { padding: 1rem }");
    sheet("@media (width > 40rem) { .row.svelte-9zz8yy { display: flex } }");
    expect(
      await kept(
        '<div class="card svelte-1abc2de"><p class="row svelte-9zz8yy"></p></div>',
      ),
    ).toBe(true);
    expect(await kept('<div class="card svelte-0ld0ne"></div>')).toBe(false);
  });

  it("are seen when they load later", async () => {
    vi.resetModules();
    expect(await kept('<div class="svelte-1ate1y"></div>')).toBe(false);
    sheet(".svelte-1ate1y { color: red }");
    expect(await kept('<div class="svelte-1ate1y"></div>')).toBe(true);
  });

  it("are seen when one route's styles are swapped for another's", async () => {
    vi.resetModules();
    sheet(".a.svelte-r0utea {}");
    expect(await kept('<div class="svelte-r0uteb"></div>')).toBe(false);
    document.head.replaceChildren();
    sheet(".b.svelte-r0uteb {}");
    expect(await kept('<div class="svelte-r0uteb"></div>')).toBe(true);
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
