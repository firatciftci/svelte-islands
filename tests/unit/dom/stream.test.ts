import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STREAM } from "#lib/inline.js";
import { streamedNow, streamedOf } from "#lib/runtime.js";

type Shared = {
  isClaiming?: boolean;
  arrived?: Map<string, string | null>;
  streamed?: Map<string, (html: string | null) => void>;
};

const scope = globalThis as typeof globalThis & {
  __svelteIslands?: Shared;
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
