import { createRawSnippet, flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Body, Wake } from "#lib/wake.js";
import { Part, serialize } from "#lib/part.js";
import { start } from "#lib/shell.svelte.js";

const fake = vi.hoisted(() => ({
  calls: [] as Array<{ mode: string; target: HTMLElement; wake: Wake }>,
}));

vi.mock("#lib/wake.js", () => ({
  activate: (
    target: HTMLElement,
    state: string | undefined,
    file: string | null,
    wake: Wake,
  ) => {
    fake.calls.push({ mode: `${state ?? ""} ${file ?? ""}`, target, wake });
    return () => {};
  },
  render: (target: HTMLElement, wake: Wake, fired: string) => {
    fake.calls.push({ mode: `render ${fired}`, target, wake });
    return () => {};
  },
  codeOf: (_: unknown, chunk: () => Promise<unknown>) => ({
    now: () => null,
    load: chunk,
    bytes: () => null,
  }),
}));

vi.mock("#lib/runtime.js", () => ({ holdSwaps: () => {}, partsOf: () => [] }));

const body: Body = createRawSnippet(() => ({ render: () => "<p></p>" }));

async function load() {
  return { body };
}

async function loadScript(): Promise<never> {
  throw new Error("no page script");
}

function partOf(name: string) {
  return new Part({
    name,
    hash: `${name}-hash-0000000000`.slice(0, 22),
    source: "/",
    bytes: 10,
    isPrivate: true,
    loaded: { value: [] },
  });
}

type Scope = {
  at: number | null;
  names: Array<string>;
  own: object;
  live?: Array<string>;
} | null;

function sentOf(part: Part, module: string, state: string, scope: Scope) {
  return {
    part,
    key: part.name,
    state,
    file: state === "deferred" ? "deferred.html" : null,
    needs: null,
    module,
    hydrate: null,
    reveal: "visible",
    margin: null,
    media: null,
    prefetch: true,
    scope: scope == null ? null : { live: [], ...scope },
    context: [[false, "tone", "warm"]],
  };
}

function page(
  islands: Array<ReturnType<typeof sentOf>>,
  scopes: Array<Record<string, unknown>> = [],
  modules = islands.map((island) => island.module),
  script: object | null = null,
) {
  const elements = islands
    .map(
      (island, index) =>
        `<div data-island="${island.part.hash}" data-island-module="${modules[index] ?? ""}" data-island-state="${island.state}"></div>`,
    )
    .join("");
  document.body.innerHTML = `${elements}<script type="application/json" id="svelte-islands">${serialize({ scopes, islands, script }, true)}</script>`;
}

beforeEach(() => {
  fake.calls = [];
  document.body.replaceChildren();
});

describe("the island boot", () => {
  it("starts each island the way its state says", () => {
    page([
      sentOf(partOf("a"), "m1", "static", null),
      sentOf(partOf("b"), "m2", "deferred", null),
      sentOf(partOf("c"), "m3", "fresh", null),
      sentOf(partOf("d"), "m4", "client", null),
    ]);
    start(load, loadScript);
    expect(fake.calls.map((call) => call.mode)).toStrictEqual([
      "static ",
      "deferred deferred.html",
      "fresh ",
      "client ",
    ]);
    expect(fake.calls[0]?.wake.hydrate()).toStrictEqual(["interaction"]);
    expect(fake.calls[3]?.wake.hydrate()).toStrictEqual(["visible"]);
    expect(fake.calls[0]?.wake.context?.get("tone")).toBe("warm");
  });

  it("skips an island the server couldn't send, and starts the next one of its part on its own element", () => {
    const first = sentOf(partOf("a"), "m1", "static", null);
    const second = sentOf(partOf("a"), "m1", "static", null);
    page([first, second]);
    const payload = document.querySelector("#svelte-islands");
    if (payload != null) {
      payload.textContent = serialize(
        { scopes: [], islands: [first.part.hash, second], script: null },
        true,
      );
    }
    start(load, loadScript);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.target).toBe(
      document.querySelectorAll("[data-island-module]")[1],
    );
  });

  it("skips an element whose module doesn't match what was sent", () => {
    page([sentOf(partOf("a"), "m1", "static", null)], [], ["other"]);
    start(load, loadScript);
    expect(fake.calls).toStrictEqual([]);
  });

  it("renders in the browser on the element it was released from", () => {
    page([sentOf(partOf("a"), "m1", "deferred", null)]);
    start(load, loadScript);
    const [call] = fake.calls;
    call?.wake.onRelease();
    expect(fake.calls.map((each) => each.mode)).toStrictEqual([
      "deferred deferred.html",
      "render eager",
    ]);
    expect(fake.calls[1]?.target).toBe(call?.target);
  });

  it("gives a component's islands one live copy of the page values, and keeps their own apart", () => {
    page(
      [
        sentOf(partOf("a"), "m1", "static", {
          at: 0,
          names: ["count"],
          own: { item: "first" },
        }),
        sentOf(partOf("b"), "m2", "static", {
          at: 0,
          names: ["count"],
          own: { item: "second" },
        }),
      ],
      [{ count: 2 }],
    );
    start(load, loadScript);
    const [first, second] = fake.calls.map(
      (call) => call.wake.scope as { count: number; item: string },
    );
    const seen: Array<number | undefined> = [];
    const stop = $effect.root(() => {
      $effect(() => {
        seen.push(second?.count);
      });
    });
    flushSync();
    if (first != null) {
      first.count = 5;
      first.item = "changed";
    }
    flushSync();
    stop();
    expect(seen).toStrictEqual([2, 5]);
    expect(second?.item).toBe("second");
    expect(first?.item).toBe("changed");
  });
});

describe("the page script on a page with csr = false", () => {
  const script = {
    id: "s1",
    page: {
      data: { start: 5 },
      form: null,
      params: { slug: "first" },
      url: "https://site.test/posts/first",
      status: 200,
      route: "/posts/[slug]",
    },
    context: [[false, "tone", "warm"]],
  };

  async function settled() {
    for (let turn = 0; turn < 5; turn++) {
      await Promise.resolve();
    }
    flushSync();
  }

  it("runs the page script once, and its islands share its live values", async () => {
    const Page = (await import("./page-script.svelte")).default;
    const scripts = vi.fn(async () => ({ default: Page }));
    page(
      [
        sentOf(partOf("a"), "m1", "static", {
          at: null,
          names: [],
          own: {},
          live: ["count", "add"],
        }),
        sentOf(partOf("b"), "m2", "static", {
          at: null,
          names: [],
          own: {},
          live: ["count"],
        }),
      ],
      [],
      undefined,
      script,
    );
    start(load, scripts);
    expect(fake.calls).toStrictEqual([]);
    await settled();
    expect(scripts).toHaveBeenCalledTimes(1);
    expect(scripts).toHaveBeenCalledWith("s1");
    const [first, second] = fake.calls.map(
      (call) => call.wake.scope as { count: number; add?: () => void },
    );
    expect(first?.count).toBe(5);
    first?.add?.();
    flushSync();
    expect(second?.count).toBe(6);
    if (second != null) {
      second.count = 10;
    }
    flushSync();
    expect(first?.count).toBe(10);
    expect(fake.calls[0]?.wake.context?.get("tone")).toBe("warm");
  });

  it("serves $app/state from the page the server sent", async () => {
    const Page = (await import("./page-script.svelte")).default;
    const { page: state } = await import("#lib/shell.svelte.js");
    page(
      [
        sentOf(partOf("a"), "m1", "static", {
          at: null,
          names: [],
          own: {},
          live: ["count"],
        }),
      ],
      [],
      undefined,
      script,
    );
    start(load, async () => ({ default: Page }));
    await settled();
    expect(state.params).toStrictEqual({ slug: "first" });
    expect(state.url.pathname).toBe("/posts/first");
    expect(state.route.id).toBe("/posts/[slug]");
  });

  it("still starts the islands when the page script fails to load", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    page([sentOf(partOf("a"), "m1", "static", null)], [], undefined, script);
    start(load, loadScript);
    await settled();
    expect(fake.calls.map((call) => call.mode)).toStrictEqual(["static "]);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
