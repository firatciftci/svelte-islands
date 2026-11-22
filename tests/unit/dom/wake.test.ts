import type { Component } from "svelte";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRawSnippet, flushSync } from "svelte";
import { compile } from "svelte/compiler";
import { render as renderServer } from "svelte/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Fresh } from "#lib/part.js";
import type { Body, Wake } from "#lib/wake.js";
import { Part } from "#lib/part.js";
import { Gone } from "#lib/runtime.js";
import { activate, codeOf, render } from "#lib/wake.js";

const fake = vi.hoisted(() => ({
  starts: [] as Array<{ when: unknown; start: (fired: string) => void }>,
  stopped: 0,
  loaded: [] as Array<string>,
  values: new Map<string, unknown>(),
  failure: null as Error | null,
  holding: false,
  release: () => {},
  markup: null as Error | null,
  fresh: null as Fresh | null,
  html: "",
  now: false,
  wants: [] as Array<(want: string) => void>,
}));

vi.mock("#lib/skeletons.js", () => ({ capture: () => () => {} }));

vi.mock("#lib/idle.js", () => ({ idle: () => () => {} }));

vi.mock("#lib/held.js", () => ({
  intercept: () => ({
    isHolding: () => fake.holding,
    release: () => {
      fake.release();
    },
    stop: () => {},
  }),
  keepFields: () => null,
}));

vi.mock("#lib/schedule.js", () => {
  const nothing = () => {};
  return {
    watch: (
      _element: Element,
      when: unknown,
      start: (fired: string) => void,
    ) => {
      if (when !== "visible" || fake.starts.length === 0) {
        fake.starts.push({ when, start });
      }
      return {
        now: () => start("eager"),
        stop: () => {
          fake.stopped++;
        },
      };
    },
    schedule: (run: () => void) => {
      run();
      return { hurry: nothing, cancel: nothing };
    },
    onIntent: () => nothing,
  };
});

vi.mock("#lib/runtime.js", () => {
  class Gone extends Error {}
  const value = async (part: { name: string }) => {
    fake.loaded.push(part.name);
    if (fake.failure != null) {
      throw fake.failure;
    }
    return fake.values.get(part.name);
  };
  const nothing = () => {};
  return {
    Gone,
    load: value,
    loadSoon: value,
    loadNow: (part: { name: string }) =>
      fake.now ? { value: fake.values.get(part.name) } : null,
    whenWanted: (run: (want: string) => void) => {
      fake.wants.push(run);
      return nothing;
    },
    markupOf: async () => {
      if (fake.markup != null) {
        throw fake.markup;
      }
      return fake.html;
    },
    markupNow: () => null,
    STREAMED: "~",
    streamedOf: async () => "",
    streamedNow: () => null,
    freshOf: async () => fake.fresh,
    prefetch: nothing,
    partsOf: () => [],
    isFirstGone: (error: unknown) => error instanceof Gone,
    isPrefetched: () => false,
  };
});

const counter: Body = createRawSnippet((rows: () => { count: number }) => ({
  render: () => `<button>${rows().count} rows</button>`,
}));

function partOf(name: string, count: number) {
  fake.values.set(name, { count });
  return new Part({ name, hash: `${name}-hash`, source: "/", bytes: 10 });
}

function wakeOf(part: Part, overrides: Partial<Wake> = {}): Wake {
  return {
    part,
    key: part.name,
    needs: [],
    hydrate: () => ["visible"],
    reveal: "visible",
    options: {},
    code: codeOf(counter, undefined),
    scope: undefined,
    context: undefined,
    prefetch: false,
    onGone: vi.fn(),
    onRelease: vi.fn(),
    ...overrides,
  };
}

const ASYNC = path.resolve("tests/unit/dom/.async-card");

function control() {
  return { rouse: () => {} };
}

async function asyncCard() {
  const card = `<script>
  const words = $derived(await new Promise((resolve) => setTimeout(() => resolve("arrived"), 10)));
  let count = $state(0);
</script>
<p>{words}</p><button type="button" onclick={() => { count++; }}>Clicked {count}</button>`;
  const snippets = `<script module>
  import Card from "./Card.TARGET.js";
  export { card };
</script>
{#snippet card()}<Card />{/snippet}`;
  const frame = await readFile(path.resolve("src/lib/frame.svelte"), "utf8");
  await mkdir(ASYNC, { recursive: true });
  for (const target of ["client", "server"] as const) {
    const write = async (name: string, source: string) => {
      const { code } = compile(
        source.replace("TARGET", () => target),
        {
          filename: `${name}.svelte`,
          generate: target,
          experimental: { async: true },
        },
      ).js;
      await writeFile(path.join(ASYNC, `${name}.${target}.js`), code);
    };
    await write("Card", card);
    await write("Snippets", snippets);
    await write("Frame", frame);
  }
  const load = async <T>(name: string) =>
    (await import(/* @vite-ignore */ path.join(ASYNC, name))) as T;
  const server = await load<{ card: Body }>("Snippets.server.js");
  const Frame = await load<{
    default: Component<{ body: Body; value: unknown }>;
  }>("Frame.server.js");
  const { body: html } = await renderServer(Frame.default, {
    props: { body: server.card, value: null },
  });
  const client = await load<{ card: Body }>("Snippets.client.js");
  return { body: client.card, html };
}

function islandWith(html: string, state: string) {
  const target = document.createElement("div");
  target.dataset.islandState = state;
  target.setAttribute("aria-busy", "true");
  target.innerHTML = html;
  document.body.append(target);
  return target;
}

function serverHtml(count: number) {
  return `<!--[--><button>${count} rows</button><!----><!--]-->`;
}

async function fire(index = 0, strategy = "visible") {
  fake.starts[index]?.start(strategy);
  await vi.waitFor(() => {
    expect(fake.loaded.length).toBeGreaterThan(0);
  });
  await Promise.resolve();
  await Promise.resolve();
  flushSync();
}

beforeEach(() => {
  fake.starts = [];
  fake.stopped = 0;
  fake.loaded = [];
  fake.values.clear();
  fake.failure = null;
  fake.holding = false;
  fake.release = () => {};
  fake.markup = null;
  fake.html = "";
  fake.fresh = null;
  fake.now = false;
  fake.wants = [];
  document.body.replaceChildren();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await rm(ASYNC, { recursive: true, force: true });
});

describe("codeOf", () => {
  it("needs a snippet or a chunk", () => {
    expect(() => codeOf(undefined, undefined)).toThrow(
      /^islands_missing_children\n/u,
    );
  });

  it("loads a chunk once, and has its body afterward", async () => {
    const chunk = vi.fn(async () => ({ body: counter }));
    const code = codeOf(undefined, chunk);
    expect(code.now()).toBeNull();
    await Promise.all([code.load(), code.load()]);
    expect(chunk).toHaveBeenCalledTimes(1);
    expect(code.now()).toBe(counter);
  });
});

describe("a static island", () => {
  it("hydrates the server HTML in place once its strategy fires", async () => {
    const part = partOf("rows", 3);
    const target = islandWith(serverHtml(3), "static");
    const button = target.querySelector("button");
    const stop = activate(target, "static", null, wakeOf(part), control());
    expect(target.dataset.islandState).toBe("static");
    await fire();
    expect(target.dataset.islandState).toBe("live");
    expect(target.querySelector("button")).toBe(button);
    expect(fake.loaded).toStrictEqual(["rows"]);
    stop();
    expect(fake.stopped).toBeGreaterThan(0);
  });

  it("replays a held click only once an async component's work resolves", async () => {
    const { body, html } = await asyncCard();
    const part = partOf("card", 0);
    const target = islandWith(html, "static");
    const pressed: Array<string> = [];
    fake.holding = true;
    fake.release = () => {
      const button = target.querySelector("button");
      button?.click();
      flushSync();
      pressed.push(button?.textContent ?? "");
    };
    activate(
      target,
      "static",
      null,
      wakeOf(part, { code: codeOf(body, undefined) }),
      control(),
    );
    await fire();
    await vi.waitFor(() => {
      expect(pressed).toStrictEqual(["Clicked 1"]);
    });
  });

  it("leaves the server HTML alone when it's stopped before the data arrives", async () => {
    const part = partOf("rows", 3);
    const target = islandWith(serverHtml(3), "static");
    const stop = activate(target, "static", null, wakeOf(part), control());
    stop();
    await fire();
    expect(target.dataset.islandState).toBe("static");
  });

  it("asks for a reload once when its part is gone, and not for other failures", async () => {
    const part = partOf("rows", 3);
    const gone = wakeOf(part);
    fake.failure = new Gone("gone");
    activate(
      islandWith(serverHtml(3), "static"),
      "static",
      null,
      gone,
      control(),
    );
    await fire();
    expect(gone.onGone).toHaveBeenCalledTimes(1);
    fake.loaded = [];
    fake.starts = [];
    fake.failure = new Error("offline");
    const offline = wakeOf(part);
    activate(
      islandWith(serverHtml(3), "static"),
      "static",
      null,
      offline,
      control(),
    );
    await fire();
    expect(offline.onGone).not.toHaveBeenCalled();
  });
});

describe("a client island", () => {
  it("hands over to the host once its strategy fires", async () => {
    const wake = wakeOf(partOf("rows", 5));
    const target = islandWith(`<div class="island-shell"></div>`, "client");
    activate(target, "client", null, wake, control());
    expect(wake.onRelease).not.toHaveBeenCalled();
    fake.starts[0]?.start("visible");
    expect(wake.onRelease).toHaveBeenCalledExactlyOnceWith("visible");
  });

  it("wakes for find in page only when it has an outline", () => {
    const busy = islandWith(`<div class="island-shell"></div>`, "client");
    activate(busy, "client", null, wakeOf(partOf("rows", 5)), control());
    expect(fake.wants).toHaveLength(0);
    const wake = wakeOf(partOf("rows", 5));
    const outlined = islandWith(`<div class="island-shell"></div>`, "client");
    outlined.removeAttribute("aria-busy");
    activate(outlined, "client", null, wake, control());
    fake.wants[0]?.("find");
    expect(wake.onRelease).toHaveBeenCalledExactlyOnceWith("eager");
  });

  it("hands over at once to print when its code and data are at hand", () => {
    const wake = wakeOf(partOf("rows", 5));
    const target = islandWith(`<div class="island-shell"></div>`, "client");
    target.removeAttribute("aria-busy");
    activate(target, "client", null, wake, control());
    fake.wants[0]?.("print");
    expect(wake.onRelease).not.toHaveBeenCalled();
    fake.now = true;
    fake.wants[0]?.("print");
    expect(wake.onRelease).toHaveBeenCalledExactlyOnceWith();
  });
});

describe("render", () => {
  it("replaces the skeleton with the island once its data and code load", async () => {
    const part = partOf("rows", 5);
    const target = islandWith(`<div class="island-shell"></div>`, "client");
    render(target, wakeOf(part), "visible");
    await vi.waitFor(() => {
      expect(target.getHTML()).toContain("5 rows");
    });
    expect(target.querySelector(".island-shell")).toBeNull();
    expect(target.dataset.islandState).toBe("live");
    expect(target.hasAttribute("aria-busy")).toBe(false);
  });

  it("renders at once when its data and code are at hand", () => {
    fake.now = true;
    const target = islandWith(`<div class="island-shell"></div>`, "client");
    render(target, wakeOf(partOf("rows", 6)), "eager");
    expect(target.getHTML()).toContain("6 rows");
    expect(fake.loaded).toStrictEqual([]);
  });

  it("asks for a reload once when its part is gone", async () => {
    fake.failure = new Gone("gone");
    const wake = wakeOf(partOf("rows", 5));
    render(
      islandWith(`<div class="island-shell"></div>`, "client"),
      wake,
      "visible",
    );
    await vi.waitFor(() => {
      expect(wake.onGone).toHaveBeenCalledTimes(1);
    });
  });
});

describe("a deferred island", () => {
  it("puts the deferred HTML in place of the skeleton, then waits to hydrate it", async () => {
    const part = partOf("rows", 2);
    const target = islandWith(`<div class="island-shell"></div>`, "deferred");
    fake.html = serverHtml(2);
    activate(
      target,
      "deferred",
      "rows.html",
      wakeOf(part, { hydrate: () => ["interaction"] }),
      control(),
    );
    fake.starts[0]?.start("visible");
    await vi.waitFor(() => {
      expect(target.dataset.islandState).toBe("static");
    });
    expect(target.textContent).toContain("2 rows");
    expect(target.hasAttribute("aria-busy")).toBe(false);
    expect(fake.starts.map((each) => each.when)).toStrictEqual([
      "visible",
      ["interaction"],
    ]);
  });

  it("hands over to the host at once when the HTML can't be fetched", async () => {
    const wake = wakeOf(partOf("rows", 2));
    const target = islandWith(`<div class="island-shell"></div>`, "deferred");
    fake.markup = new Error("offline");
    activate(target, "deferred", "rows.html", wake, control());
    fake.starts[0]?.start("visible");
    await vi.waitFor(() => {
      expect(wake.onRelease).toHaveBeenCalledExactlyOnceWith();
    });
  });
});

describe("a fresh island", () => {
  it("places the visitor's HTML and hydrates it from the visitor's part", async () => {
    const page = partOf("cart", 0);
    const mine = partOf("cart.mine", 4);
    const target = islandWith(`<div class="island-shell"></div>`, "fresh");
    fake.fresh = { key: "cart", html: serverHtml(4), part: mine, needs: null };
    activate(target, "fresh", null, wakeOf(page), control());
    await vi.waitFor(() => {
      expect(target.dataset.islandState).toBe("static");
    });
    await fire();
    expect(fake.loaded).toStrictEqual(["cart.mine"]);
    expect(target.dataset.islandState).toBe("live");
  });

  it("hands over to the host when there's nothing fresh", async () => {
    const wake = wakeOf(partOf("cart", 0));
    const target = islandWith(`<div class="island-shell"></div>`, "fresh");
    activate(target, "fresh", null, wake, control());
    await vi.waitFor(() => {
      expect(wake.onRelease).toHaveBeenCalledExactlyOnceWith();
    });
  });
});
