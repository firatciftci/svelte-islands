import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Handoff } from "#lib/wire.js";
import { STREAM, SWAP } from "#lib/inline.js";
import { streamedNow, streamedOf } from "#lib/runtime.js";

const scope = globalThis as typeof globalThis & {
  __svelteIslands?: Handoff;
  __svelteIslandsStream?: (id: string) => void;
};

function page(id: string) {
  document.body.innerHTML = `<div class="island" data-island="h" data-island-state="deferred" data-island-file="${id}" aria-busy="true"><div class="island-shell" aria-hidden="true"><i></i></div></div>`;
  const target = document.querySelector<HTMLElement>(".island");
  if (target == null) {
    throw new Error("no island");
  }
  return target;
}

function arrive(id: string, html: string | null, needs?: string) {
  const template = document.createElement("template");
  template.dataset.islandFor = id;
  if (html == null) {
    template.dataset.islandFailed = "";
  } else {
    template.innerHTML = html;
  }
  if (needs != null) {
    template.dataset.islandNeeds = needs;
  }
  document.body.append(template);
}

describe("the streamed island script", () => {
  beforeEach(() => {
    scope.__svelteIslands = {};
    // eslint-disable-next-line ts/no-implied-eval, ts/no-unsafe-call, no-new-func
    new Function(STREAM)();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("swaps the HTML into place before the page hydrates", () => {
    const target = page("~a");
    arrive("~a", "<p>done</p>", "[]");
    scope.__svelteIslandsStream?.("~a");
    expect(target.outerHTML).toBe(
      '<div class="island" data-island="h" data-island-state="static" data-island-file="~a" data-island-needs="[]"><p>done</p></div>',
    );
    expect(document.querySelector("template")).toBeNull();
  });

  it("turns a failed island into one that renders in the browser", () => {
    const target = page("~a");
    arrive("~a", null);
    scope.__svelteIslandsStream?.("~a");
    expect(target.dataset.islandState).toBe("client");
    expect(target.dataset.islandFile).toBeUndefined();
    expect(target.querySelector(".island-shell")).not.toBeNull();
  });

  it("leaves the DOM alone once the page is hydrating, and hands the HTML over", async () => {
    const target = page("~a");
    scope.__svelteIslands = { isClaiming: true };
    arrive("~a", "<p>done</p>");
    scope.__svelteIslandsStream?.("~a");
    expect(target.dataset.islandState).toBe("deferred");
    expect(scope.__svelteIslands.arrived?.get("~a")).toBe("<p>done</p>");
    await expect(streamedOf("~a")).resolves.toBe("<p>done</p>");
    expect(streamedNow("~a")).toBeNull();
  });

  it("resolves an island already waiting for its HTML", async () => {
    page("~a");
    scope.__svelteIslands = { isClaiming: true };
    Object.defineProperty(document, "readyState", {
      value: "loading",
      configurable: true,
    });
    const waiting = streamedOf("~a");
    arrive("~a", "<p>late</p>");
    scope.__svelteIslandsStream?.("~a");
    await expect(waiting).resolves.toBe("<p>late</p>");
    const failing = streamedOf("~b");
    arrive("~b", null);
    scope.__svelteIslandsStream?.("~b");
    await expect(failing).rejects.toThrow("streamed island ~b");
    Reflect.deleteProperty(document, "readyState");
  });
});

describe("reading streamed HTML without the script", () => {
  beforeEach(() => {
    scope.__svelteIslands = { isClaiming: true };
  });

  it("takes a template the script didn't handle", async () => {
    arrive("~c", "<p>kept</p>");
    expect(streamedNow("~c")).toBe("<p>kept</p>");
    expect(streamedNow("~c")).toBeNull();
    arrive("~d", "<p>later</p>");
    await expect(streamedOf("~d")).resolves.toBe("<p>later</p>");
  });

  it("gives up once the page has finished loading without it", async () => {
    await expect(streamedOf("~missing")).rejects.toThrow("streamed island");
  });
});

describe("the early deferred island script", () => {
  function swapEarly(files: Array<string>) {
    // eslint-disable-next-line ts/no-implied-eval, no-new-func
    const make = new Function(`return ${SWAP}`) as () => (
      prefix: string,
      files: Array<string>,
    ) => void;
    make()("/_parts/", files);
    return scope.__svelteIslands?.early;
  }

  beforeEach(() => {
    scope.__svelteIslands = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<p>early</p>")),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("swaps the HTML into place before the page's code arrives", async () => {
    const target = page("a.html");
    const early = swapEarly(["a.html"]);
    await expect(early?.get("a.html")).resolves.toBe("<p>early</p>");
    expect(target.outerHTML).toBe(
      '<div class="island" data-island="h" data-island-state="static" data-island-file="a.html"><p>early</p></div>',
    );
    expect(early?.has("a.html")).toBe(false);
  });

  it("leaves the DOM to the page once it's hydrating, and keeps the HTML for it", async () => {
    const target = page("a.html");
    scope.__svelteIslands = { isClaiming: true };
    const early = swapEarly(["a.html"]);
    await expect(early?.get("a.html")).resolves.toBe("<p>early</p>");
    expect(target.dataset.islandState).toBe("deferred");
    expect(early?.has("a.html")).toBe(true);
  });

  it("gives up quietly when the HTML can't be fetched", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    const target = page("a.html");
    const early = swapEarly(["a.html"]);
    await expect(early?.get("a.html")).resolves.toBeNull();
    expect(target.dataset.islandState).toBe("deferred");
  });
});
