import type { RequestEvent } from "@sveltejs/kit";
import type { Snippet } from "svelte";
import type * as SvelteServer from "svelte/server";
import { Buffer } from "node:buffer";
import { brotliDecompressSync } from "node:zlib";
import { createRawSnippet } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PartModule from "#lib/part.js";
import type * as ServerModule from "#lib/server.js";
import type { Store } from "#lib/server.js";
import { sized } from "#lib/sizes.js";
import { skeletonize } from "#lib/skeleton.js";
import { CSR_GLOBAL } from "#lib/wire.js";

const SMALL = "<ul><li>a</li></ul>";
const BIG = "<ol><li>a</li><li>b</li></ol>";

function raw(html: string): Snippet<[never]> {
  return createRawSnippet(() => ({ render: () => html }));
}

type Server = typeof ServerModule;

const ORIGIN = "https://site.test";

function memoryStore() {
  const held = new Map<string, string>();
  const store: Store = {
    get: async (key) => held.get(key) ?? null,
    set: async (key, text) => held.set(key, text),
  };
  return { held, store };
}

function eventFor(
  path: string,
  {
    headers = {},
    method = "GET",
    fetcher = async () => new Response("{}"),
  }: {
    headers?: Record<string, string>;
    method?: string;
    fetcher?: (target: URL, init: RequestInit) => Promise<Response>;
  } = {},
) {
  const url = new URL(path, ORIGIN);
  return {
    url,
    locals: {},
    tracing: { enabled: false },
    route: { id: url.pathname },
    isDataRequest: false,
    request: new Request(url, { method, headers }),
    fetch: async (target: URL, init: RequestInit) => fetcher(target, init),
    cookies: { get: () => {}, getAll: () => [] },
  } as unknown as RequestEvent;
}

describe("the part server", () => {
  let server: Server;
  let enter: (event: RequestEvent) => void;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("$app/env", () => ({
      dev: false,
      building: false,
      version: "test",
    }));
    server = await import("#lib/server.js");
    ({ enter } = await import("../stubs/server.js"));
  });

  async function serve(
    event: RequestEvent,
    handler: ReturnType<Server["islandsHandle"]>,
  ) {
    return handler({ event, resolve: async () => new Response("page") });
  }

  function publish(value: unknown, options?: Parameters<Server["part"]>[2]) {
    enter(eventFor("/page"));
    return server.part("thing", value, options);
  }

  const large = { rows: "x".repeat(8000) };

  it("serves a part it made, immutably", async () => {
    const handler = server.islandsHandle();
    const made = publish(large);
    const response = await serve(
      eventFor(`/_parts/${made.hash}.json`),
      handler,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("immutable");
    expect(response.headers.get("etag")).toBe(`"${made.hash}.json"`);
    expect(await response.text()).toContain("xxx");
  });

  it("follows an object the app changes between requests", () => {
    const rows = [{ name: "a" }, { name: "b" }];
    const first = publish(rows);
    rows.push({ name: "c" });
    const second = publish(rows);
    expect(second.hash).not.toBe(first.hash);
    expect(second.bytes).toBeGreaterThan(first.bytes);
    rows.pop();
    expect(publish(rows).hash).toBe(first.hash);
    expect(publish(new Date(0)).hash).toBe(publish(new Date(0)).hash);
  });

  it("answers tabs left open from before file names ended in .json", async () => {
    const handler = server.islandsHandle();
    const made = publish(large);
    const part = await serve(eventFor(`/_parts/${made.hash}`), handler);
    expect(part.status).toBe(200);
    expect(await part.text()).toContain("xxx");
    const shapes = await serve(eventFor("/_parts/skeletons"), handler);
    expect(shapes.status).toBe(200);
  });

  it("answers 304 to a matching validator, compressed or not", async () => {
    const handler = server.islandsHandle();
    const made = publish(large);
    for (const etag of [`"${made.hash}.json"`, `"${made.hash}.json-br"`]) {
      const response = await serve(
        eventFor(`/_parts/${made.hash}.json`, {
          headers: { "if-none-match": etag },
        }),
        handler,
      );
      expect(response.status).toBe(304);
    }
  });

  it("compresses with Brotli when the browser accepts it", async () => {
    const handler = server.islandsHandle();
    const made = publish(large);
    const event = eventFor(`/_parts/${made.hash}.json`, {
      headers: { "accept-encoding": "gzip, br" },
    });
    const response = await serve(event, handler);
    expect(response.headers.get("content-encoding")).toBe("br");
    expect(response.headers.get("vary")).toBe("accept-encoding");
    expect(response.headers.get("etag")).toBe(`"${made.hash}.json-br"`);
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.length).toBeLessThan(200);
    expect(brotliDecompressSync(body).toString()).toContain("xxx");
  });

  it("leaves small parts and other browsers uncompressed", async () => {
    const handler = server.islandsHandle();
    const small = publish({ a: 1 });
    const big = publish(large);
    const asks = [
      eventFor(`/_parts/${small.hash}.json`, {
        headers: { "accept-encoding": "br" },
      }),
      eventFor(`/_parts/${big.hash}.json`, {
        headers: { "accept-encoding": "gzip" },
      }),
    ];
    for (const event of asks) {
      const response = await serve(event, handler);
      expect(response.headers.has("content-encoding")).toBe(false);
    }
  });

  it("can turn compression off", async () => {
    const handler = server.islandsHandle({ compress: false });
    const made = publish(large);
    const response = await serve(
      eventFor(`/_parts/${made.hash}.json`, {
        headers: { "accept-encoding": "br" },
      }),
      handler,
    );
    expect(response.headers.has("content-encoding")).toBe(false);
  });

  it.each([
    ["a bad name", "/_parts/nope"],
    ["a name with no extension", "/_parts/aaaaaaaaaaaaaaaaaaaaaa"],
    ["a dotted name", "/_parts/aaaaaaaaaaaaaaaaaaaaaa.js"],
    ["a slash", "/_parts/aaaaaaaaaaaaaaaaaaaaaa/x"],
  ])("answers 404 to %s", async (_, path) => {
    const handler = server.islandsHandle();
    const fetcher = vi.fn(async () => new Response("{}"));
    const response = await serve(eventFor(path, { fetcher }), handler);
    expect(response.status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses to write", async () => {
    const handler = server.islandsHandle();
    const made = publish(large);
    const response = await serve(
      eventFor(`/_parts/${made.hash}.json`, { method: "POST" }),
      handler,
    );
    expect(response.status).toBe(404);
  });

  it("answers an unknown part with 404 and no-store", async () => {
    const handler = server.islandsHandle();
    const response = await serve(
      eventFor(`/_parts/${"a".repeat(22)}.json`),
      handler,
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  describe("recovering a missing part", () => {
    const missing = "a".repeat(22);

    it.each([
      ["another site", "https://evil.test/"],
      ["a protocol-relative URL", "//evil.test/"],
      ["a backslash", String.raw`/\evil.test`],
      ["a backslash after a slash", String.raw`/\/evil.test`],
      ["a tab in the host", "/\t/evil.test"],
      ["a relative path", "page"],
      ["its own prefix", "/_parts/abc"],
      ["a walk back into its prefix", "/x/../_parts/abc"],
      ["a dot segment before its prefix", "/./_parts/abc"],
      ["an encoded dot segment", "/%2e/_parts/abc"],
      ["a walk out and back in", "/_parts/../_parts/abc"],
    ])("refuses %s, for data and for HTML", async (_, source) => {
      const handler = server.islandsHandle();
      for (const file of [`${missing}.json`, `${missing}.html`]) {
        const fetcher = vi.fn(async (_target: URL) => new Response("{}"));
        const response = await serve(
          eventFor(`/_parts/${file}?u=${encodeURIComponent(source)}`, {
            fetcher,
          }),
          handler,
        );
        const asked = fetcher.mock.calls.map(([target]) => target.href);
        expect(asked.filter((url) => !url.startsWith(ORIGIN))).toStrictEqual(
          [],
        );
        expect(asked.filter((url) => url.includes("/_parts/"))).toStrictEqual(
          [],
        );
        expect(response.status).toBe(404);
      }
    });

    it("reruns the page's data and returns the part it makes", async () => {
      const handler = server.islandsHandle();
      const value = { rows: "y".repeat(8000) };
      enter(eventFor("/probe"));
      const { hash } = server.part("thing", value);
      vi.resetModules();
      server = await import("#lib/server.js");
      ({ enter } = await import("../stubs/server.js"));
      const fresh = server.islandsHandle();
      expect(handler).not.toBe(fresh);
      const fetcher = vi.fn(async (target: URL, init: RequestInit) => {
        enter(
          eventFor(target.href, {
            headers: Object.fromEntries(new Headers(init.headers)),
          }),
        );
        server.part("thing", value);
        return new Response("{}");
      });
      const response = await serve(
        eventFor(`/_parts/${hash}.json?u=${encodeURIComponent("/page?x=1")}`, {
          fetcher,
        }),
        fresh,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("yyy");
      expect(String(fetcher.mock.calls[0]?.[0])).toBe(
        `${ORIGIN}/page/__data.json?x=1`,
      );
    });

    it("shares one run and then stops rerunning for misses", async () => {
      const handler = server.islandsHandle();
      const fetcher = vi.fn(async () => new Response("{}"));
      const event = () =>
        eventFor(`/_parts/${missing}.json?u=/page`, { fetcher });
      const responses = await Promise.all([
        serve(event(), handler),
        serve(event(), handler),
        serve(event(), handler),
      ]);
      expect(responses.map(({ status }) => status)).toStrictEqual([
        404, 404, 404,
      ]);
      expect((await serve(event(), handler)).status).toBe(404);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    function rerunMaking(values: Array<unknown>) {
      return vi.fn(async (target: URL, init: RequestInit) => {
        enter(
          eventFor(target.href, {
            headers: Object.fromEntries(new Headers(init.headers)),
          }),
        );
        for (const value of values) {
          server.part("thing", value);
        }
        return new Response("{}");
      });
    }

    async function forgotten(values: Array<unknown>) {
      server.islandsHandle();
      enter(eventFor("/probe"));
      const hashes = values.map((value) => server.part("thing", value).hash);
      vi.resetModules();
      server = await import("#lib/server.js");
      ({ enter } = await import("../stubs/server.js"));
      return { handler: server.islandsHandle(), hashes };
    }

    it("publishes only the part it was asked for when the visitor sent cookies", async () => {
      const values = [{ rows: "a".repeat(8000) }, { rows: "b".repeat(8000) }];
      const { handler, hashes } = await forgotten(values);
      const [asked, sibling] = hashes;
      const fetcher = rerunMaking(values);
      const recovered = await serve(
        eventFor(`/_parts/${asked}.json?u=/page`, {
          fetcher,
          headers: { cookie: "session=ada" },
        }),
        handler,
      );
      expect(recovered.status).toBe(200);
      const again = await serve(eventFor(`/_parts/${asked}.json`), handler);
      expect(again.status).toBe(200);
      const other = await serve(eventFor(`/_parts/${sibling}.json`), handler);
      expect(other.status).toBe(404);
    });

    it("publishes every part it made when the visitor sent no cookies", async () => {
      const values = [{ rows: "a".repeat(8000) }, { rows: "b".repeat(8000) }];
      const { handler, hashes } = await forgotten(values);
      const [asked, sibling] = hashes;
      const fetcher = rerunMaking(values);
      await serve(
        eventFor(`/_parts/${asked}.json?u=/page`, { fetcher }),
        handler,
      );
      const other = await serve(eventFor(`/_parts/${sibling}.json`), handler);
      expect(other.status).toBe(200);
    });

    it("runs at most its concurrency under a flood of random names", async () => {
      const handler = server.islandsHandle();
      let running = 0;
      let most = 0;
      const fetcher = vi.fn(async () => {
        running++;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return new Response("{}");
      });
      const responses = await Promise.all(
        Array.from({ length: 200 }, async (_, index) =>
          serve(
            eventFor(
              `/_parts/${String(index).padStart(22, "x")}.json?u=/page/${index}`,
              { fetcher },
            ),
            handler,
          ),
        ),
      );
      const statuses = responses.map(({ status }) => status);
      expect(most).toBe(4);
      expect(fetcher).toHaveBeenCalledTimes(36);
      expect(statuses.filter((status) => status === 503)).toHaveLength(164);
      expect(statuses.filter((status) => status === 404)).toHaveLength(36);
    });

    it("keeps different languages apart", async () => {
      const handler = server.islandsHandle();
      const fetcher = vi.fn(async () => new Response("{}"));
      for (const language of ["en", "fr", "en"]) {
        await serve(
          eventFor(`/_parts/${missing}.json?u=/page`, {
            fetcher,
            headers: { "accept-language": language },
          }),
          handler,
        );
      }
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("answers 503 with retry-after when too many are waiting", async () => {
      const handler = server.islandsHandle({
        rebuild: { concurrency: 1, queue: 0 },
      });
      let open = () => {};
      const fetcher = vi.fn(
        async () =>
          new Promise<Response>((resolve) => {
            open = () => {
              resolve(new Response("{}"));
            };
          }),
      );
      const first = serve(
        eventFor(`/_parts/${missing}.json?u=/a`, { fetcher }),
        handler,
      );
      await vi.waitFor(() => {
        expect(fetcher).toHaveBeenCalled();
      });
      const second = await serve(
        eventFor(`/_parts/${missing}.json?u=/b`, { fetcher }),
        handler,
      );
      expect(second.status).toBe(503);
      expect(second.headers.get("retry-after")).toBe("1");
      expect(second.headers.get("cache-control")).toBe("no-store");
      open();
      await first;
    });

    it("answers 503 when a rerun takes too long", async () => {
      const handler = server.islandsHandle({ rebuild: { timeout: 5 } });
      const response = await serve(
        eventFor(`/_parts/${missing}.json?u=/a`, {
          fetcher: async () => new Promise<Response>(() => {}),
        }),
        handler,
      );
      expect(response.status).toBe(503);
    });

    it("can be turned off", async () => {
      const handler = server.islandsHandle({ rebuild: false });
      const fetcher = vi.fn(async () => new Response("{}"));
      const response = await serve(
        eventFor(`/_parts/${missing}.json?u=/a`, { fetcher }),
        handler,
      );
      expect(response.status).toBe(404);
      expect(fetcher).not.toHaveBeenCalled();
    });
  });

  describe("eager parts", () => {
    function made(
      isDataRequest: boolean,
      options?: Parameters<Server["part"]>[2],
    ) {
      const event = eventFor("/page");
      enter({ ...event, isDataRequest });
      return server.part("thing", { rows: "x".repeat(8000) }, options);
    }

    it("starts loading auto parts as soon as a data request arrives", () => {
      expect(made(true).isEager).toBe(true);
    });

    it("leaves auto parts to the island on a full page load", () => {
      expect(made(false).isEager).toBe(false);
    });

    it("always starts preload parts", () => {
      expect(made(false, { fetch: "preload" }).isEager).toBe(true);
    });

    it("never starts lazy parts", () => {
      expect(made(true, { fetch: "lazy" }).isEager).toBe(false);
    });
  });

  describe("private parts", () => {
    const secret = { token: "s3cret-token", rows: "z".repeat(8000) };

    it("never reach the store or a public URL", async () => {
      const { held, store } = memoryStore();
      const handler = server.islandsHandle({ store });
      const made = publish(secret, { private: true });
      await Promise.resolve();
      expect(held.values().toArray().join("")).not.toContain("s3cret-token");
      const response = await serve(
        eventFor(`/_parts/${made.hash}.json`),
        handler,
      );
      expect(response.status).toBe(404);
    });

    it("stay inline however large they are", () => {
      server.islandsHandle();
      const made = publish(secret, { private: true });
      expect(made.isPrivate).toBe(true);
      expect(made.isInline).toBe(true);
      expect(made.loaded?.value).toBe(secret);
    });

    it("are not collected by a rebuild", async () => {
      const handler = server.islandsHandle();
      const made = publish(secret, { private: true });
      const fetcher = vi.fn(async (target: URL, init: RequestInit) => {
        enter(
          eventFor(target.href, {
            headers: Object.fromEntries(new Headers(init.headers)),
          }),
        );
        server.part("thing", secret, { private: true });
        return new Response("{}");
      });
      const response = await serve(
        eventFor(`/_parts/${made.hash}.json?u=/page`, { fetcher }),
        handler,
      );
      expect(response.status).toBe(404);
    });

    it("add no preload link", async () => {
      const event = eventFor("/page");
      enter(event);
      const handler = server.islandsHandle();
      server.part("thing", secret, { private: true, fetch: "preload" });
      let transformed = "";
      await handler({
        event,
        resolve: async (_, options) => {
          transformed =
            (await options?.transformPageChunk?.({
              html: "<head></head>",
              done: true,
            })) ?? "";
          return new Response(transformed);
        },
      });
      expect(transformed).toBe("<head></head>");
    });

    it("cannot hide inside a public part", () => {
      server.islandsHandle();
      const inner = publish(secret, { private: true });
      expect(() => publish({ inner })).toThrow(/private part/u);
    });
  });

  describe("the warning about per-visitor data", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    async function developing() {
      vi.stubGlobal(CSR_GLOBAL, {});
      vi.resetModules();
      vi.doMock("$app/env", () => ({
        dev: true,
        building: false,
        version: "test",
      }));
      server = await import("#lib/server.js");
      ({ enter } = await import("../stubs/server.js"));
      return vi.spyOn(console, "warn").mockImplementation(() => {});
    }

    async function visit(
      handler: ReturnType<Server["islandsHandle"]>,
      load: (event: RequestEvent) => void,
    ) {
      const event = eventFor("/page");
      enter(event);
      await handler({
        event,
        resolve: async (inner) => {
          load(inner);
          return new Response("page");
        },
      });
    }

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it("warns once per part when a public part follows a cookie read", async () => {
      const warn = await developing();
      const handler = server.islandsHandle();
      const load = (event: RequestEvent) => {
        event.cookies.get("session");
        server.part("account", large);
      };
      await visit(handler, load);
      await visit(handler, load);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain('part("account")');
    });

    it("stays quiet for private parts and pages without cookies", async () => {
      const warn = await developing();
      const handler = server.islandsHandle();
      await visit(handler, (event) => {
        event.cookies.get("session");
        server.part("account", large, { private: true });
      });
      await visit(handler, () => {
        server.part("public", large);
      });
      expect(warn).not.toHaveBeenCalled();
    });

    it("can be silenced", async () => {
      const warn = await developing();
      const handler = server.islandsHandle({ warnOnCookies: false });
      await visit(handler, (event) => {
        event.cookies.get("session");
        server.part("account", large);
      });
      expect(warn).not.toHaveBeenCalled();
    });

    it("stays out of production", async () => {
      vi.resetModules();
      vi.doMock("$app/env", () => ({
        dev: false,
        building: false,
        version: "test",
      }));
      server = await import("#lib/server.js");
      ({ enter } = await import("../stubs/server.js"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const handler = server.islandsHandle();
      await visit(handler, (event) => {
        event.cookies.get("session");
        server.part("account", large);
      });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it("writes public parts to the store, once each", async () => {
    const { held, store } = memoryStore();
    server.islandsHandle({ store });
    const set = vi.spyOn(store, "set");
    const made = publish(large);
    publish(large);
    await Promise.resolve();
    expect(held.get(`p:${made.hash}`)).toContain("xxx");
    expect(set).toHaveBeenCalledTimes(1);
  });

  describe("waiting for the store", () => {
    function slowStore() {
      const finished: Array<string> = [];
      const { promise, resolve: finish } = Promise.withResolvers<void>();
      const store: Store = {
        get: async () => null,
        set: async (key) => {
          await promise;
          finished.push(key);
        },
      };
      return { finished, store, finish };
    }

    async function pageWith(
      event: RequestEvent,
      handler: ReturnType<Server["islandsHandle"]>,
    ) {
      enter(event);
      return handler({
        event,
        resolve: async () => {
          server.part("big", "x".repeat(5000));
          return new Response("page");
        },
      });
    }

    it("holds the response until new parts are stored", async () => {
      const { finished, store, finish } = slowStore();
      const handler = server.islandsHandle({ store });
      const response = pageWith(eventFor("/page"), handler);
      let isDone = false;
      void response.then(() => {
        isDone = true;
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      expect(isDone).toBe(false);
      finish();
      await response;
      expect(finished).toHaveLength(1);
    });

    it("answers anyway when the store is too slow", async () => {
      const { store } = slowStore();
      const started = Date.now();
      await pageWith(eventFor("/page"), server.islandsHandle({ store }));
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it("uses waitUntil where the platform has it", async () => {
      const { store } = slowStore();
      const kept: Array<Promise<unknown>> = [];
      const event = eventFor("/page");
      Object.assign(event, {
        platform: {
          ctx: {
            waitUntil: (work: Promise<unknown>) => {
              kept.push(work);
            },
          },
        },
      });
      await pageWith(event, server.islandsHandle({ store }));
      expect(kept).toHaveLength(1);
    });

    it("doesn't wait when nothing new was made", async () => {
      const { store, finish } = slowStore();
      const handler = server.islandsHandle({ store });
      const first = pageWith(eventFor("/page"), handler);
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
      finish();
      await first;
      const started = Date.now();
      await pageWith(eventFor("/page"), handler);
      expect(Date.now() - started).toBeLessThan(200);
    });
  });

  it("reads a part from the store after memory forgets it", async () => {
    const { held, store } = memoryStore();
    held.set(`p:${"b".repeat(22)}`, "stored");
    const handler = server.islandsHandle({ store });
    const response = await serve(
      eventFor(`/_parts/${"b".repeat(22)}.json`),
      handler,
    );
    expect(await response.text()).toBe("stored");
  });

  it("survives a store that fails", async () => {
    const handler = server.islandsHandle({
      store: {
        get: async () => {
          throw new Error("down");
        },
        set: async () => {
          throw new Error("down");
        },
      },
    });
    const made = publish(large);
    const response = await serve(
      eventFor(`/_parts/${made.hash}.json`),
      handler,
    );
    expect(response.status).toBe(200);
    const unknown = await serve(
      eventFor(`/_parts/${"c".repeat(22)}.json`),
      handler,
    );
    expect(unknown.status).toBe(404);
  });

  it("drops the oldest parts past its memory budget", async () => {
    const handler = server.islandsHandle({ memory: 10_000 });
    const first = publish({ rows: "a".repeat(6000) });
    const second = publish({ rows: "b".repeat(6000) });
    expect(
      (await serve(eventFor(`/_parts/${first.hash}.json`), handler)).status,
    ).toBe(404);
    expect(
      (await serve(eventFor(`/_parts/${second.hash}.json`), handler)).status,
    ).toBe(200);
  });

  it("passes every other request through", async () => {
    const handler = server.islandsHandle();
    const response = await serve(eventFor("/page"), handler);
    expect(await response.text()).toBe("page");
  });

  it("adds a preload link for parts that ask for one", async () => {
    const event = eventFor("/page");
    enter(event);
    const handler = server.islandsHandle();
    const made = server.part("thing", large, { fetch: "preload" });
    let transformed = "";
    await handler({
      event,
      resolve: async (_, options) => {
        transformed =
          (await options?.transformPageChunk?.({
            html: "<head></head>",
            done: true,
          })) ?? "";
        return new Response(transformed);
      },
    });
    expect(transformed).toContain(`href="/_parts/${made.hash}.json"`);
    expect(transformed).toContain('rel="preload"');
  });
});

describe("pages without SvelteKit's client", () => {
  const KIT = "<script>__sveltekit_abc = { base: '' };</script>";
  let server: Server;
  let part: typeof PartModule;
  let enter: (event: RequestEvent) => void;

  async function load(isDev: boolean) {
    vi.resetModules();
    vi.doMock("$app/env", () => ({
      dev: isDev,
      building: false,
      version: "test",
    }));
    server = await import("#lib/server.js");
    part = await import("#lib/part.js");
    ({ enter } = await import("../stubs/server.js"));
  }

  beforeEach(async () => {
    vi.restoreAllMocks();
    await load(false);
  });

  function record(scope: object | null, context = new Map<unknown, unknown>()) {
    const made = server.part("shell", { rows: "x".repeat(8000) });
    part
      .scope()
      ?.adopt({
        part: made,
        key: "shell",
        render: "server",
        as: "div",
        body: raw("<p>shell</p>"),
        className: null,
        reserve: null,
        why: null,
        module: "abc123",
        hydrate: null,
        reveal: "visible",
        margin: null,
        media: null,
        prefetch: true,
        scope,
        context,
        page: null,
      });
    return made;
  }

  async function page(
    handler: ReturnType<Server["islandsHandle"]>,
    html: string,
    fill: () => void = () => {},
  ) {
    const event = eventFor("/page");
    enter(event);
    fill();
    let transformed = "";
    await handler({
      event,
      resolve: async (_, options) => {
        transformed =
          (await options?.transformPageChunk?.({ html, done: true })) ?? "";
        return new Response(transformed);
      },
    });
    return transformed;
  }

  function sent(html: string) {
    const text =
      /<script type="application\/json" id="svelte-islands">(.*?)<\/script>/u.exec(
        html,
      )?.[1];
    if (text == null) {
      return null;
    }
    const payload = part.deserialize(text) as {
      scopes: Array<Record<string, unknown>>;
      islands: Array<{
        module: string;
        scope: {
          at: number | null;
          names: Array<string>;
          own: Record<string, unknown>;
        } | null;
        context: Array<[boolean, string, unknown]>;
      }>;
    };
    return payload.islands.map((island) => ({
      ...island,
      scope:
        island.scope == null
          ? null
          : {
              ...Object.fromEntries(
                island.scope.names.map((name) => [
                  name,
                  payload.scopes[island.scope?.at ?? -1]?.[name],
                ]),
              ),
              ...island.scope.own,
            },
      payload,
    }));
  }

  it("keeps at most 256 skeletons for one part, dropping the oldest", async () => {
    const { held, store } = memoryStore();
    const handler = server.islandsHandle({ store });
    await page(handler, `<html><body>${KIT}</body></html>`, () => {
      for (let index = 0; index < 300; index++) {
        part
          .scope()
          ?.skeleton("row", `row:${index}`, () => `<p>row ${index}</p>`, null);
      }
    });
    await vi.waitFor(() => {
      expect(held.get("skeletons:row")).toContain("row:299");
    });
    const kept = Object.keys(
      JSON.parse(held.get("skeletons:row") ?? "{}") as Record<string, string>,
    );
    expect(kept).toHaveLength(256);
    expect(kept).not.toContain("row:0");
  });

  it("keeps a skeleton per size of part, stamped with the build", async () => {
    const { held, store } = memoryStore();
    const handler = server.islandsHandle({ store });
    await page(handler, `<html><body>${KIT}</body></html>`, () => {
      const scope = part.scope();
      scope?.skeleton("row", "row", () => SMALL, 1500);
      scope?.skeleton("row", "row", () => BIG, 50_000);
    });
    await vi.waitFor(() => {
      expect(held.get("skeletons:row")).toContain("<ol>");
    });
    expect(JSON.parse(held.get("skeletons:row") ?? "{}")).toStrictEqual({
      [sized("row", 1500)]: { html: skeletonize(SMALL), version: "test" },
      [sized("row", 50_000)]: { html: skeletonize(BIG), version: "test" },
    });
  });

  it("learns nothing from a render that read a private part", async () => {
    const { held, store } = memoryStore();
    const handler = server.islandsHandle({ store });
    const { peek } = await import("#lib/runtime.js");
    await page(handler, `<html><body>${KIT}</body></html>`, () => {
      const secret = server.part(
        "account",
        { name: "Alice" },
        { private: true },
      );
      const scope = part.scope();
      scope?.skeleton(
        "account",
        "account",
        () => {
          peek(secret);
          return "<p>Alice</p>";
        },
        null,
      );
      scope?.skeleton("row", "row", () => SMALL, 1500);
    });
    await vi.waitFor(() => {
      expect(held.get("skeletons:row")).toBeDefined();
    });
    expect(held.get("skeletons:account")).toBeUndefined();
  });

  it("borrows the skeleton of the nearest size when it can't draw one", async () => {
    const handler = server.islandsHandle();
    const found: Array<unknown> = [];
    await page(handler, `<html><body>${KIT}</body></html>`, () => {
      const scope = part.scope();
      scope?.skeleton("row", "row", () => SMALL, 1500);
      found.push(
        scope?.skeleton("row", "row", () => null, 3500),
        scope?.skeleton("menu", "menu", () => null, 3500),
      );
    });
    expect(found).toStrictEqual([
      { html: skeletonize(SMALL), isBorrowed: true },
      null,
    ]);
  });

  it("gives a region without a size the skeleton an island learned, marked as borrowed", async () => {
    const handler = server.islandsHandle();
    const found: Array<unknown> = [];
    await page(handler, `<html><body>${KIT}</body></html>`, () => {
      const scope = part.scope();
      found.push(scope?.shape("row"));
      scope?.skeleton("row", "row", () => SMALL, 1500);
      found.push(scope?.shape("row"));
      scope?.skeleton("row", "row", () => BIG, null);
      found.push(scope?.shape("row"));
    });
    expect(found).toStrictEqual([
      null,
      { html: skeletonize(SMALL), isBorrowed: true },
      { html: skeletonize(BIG), isBorrowed: false },
    ]);
  });

  it("marks a skeleton from another build until it's drawn again", async () => {
    const { held, store } = memoryStore();
    held.set("skeleton-names", JSON.stringify(["row"]));
    held.set(
      "skeletons:row",
      JSON.stringify({
        [sized("row", 1500)]: { html: "<p>old</p>", version: "old" },
        [sized("row", 9000)]: { html: "<p>now</p>", version: "test" },
        broken: "<p>plain</p>",
      }),
    );
    const handler = server.islandsHandle({ store });
    const response = await handler({
      event: eventFor("/_parts/skeletons.json"),
      resolve: async () => new Response("page"),
    });
    expect(await response.json()).toStrictEqual({
      shapes: {
        [sized("row", 1500)]: "<p>old</p>",
        [sized("row", 9000)]: "<p>now</p>",
      },
      older: [sized("row", 1500)],
    });
    const found: Array<unknown> = [];
    await page(handler, `<html><body>${KIT}</body></html>`, () => {
      const scope = part.scope();
      found.push(
        scope?.skeleton("row", "row", () => null, 1500),
        scope?.skeleton("row", "row", () => BIG, 1500),
      );
    });
    expect(found).toStrictEqual([
      { html: "<p>old</p>", isBorrowed: true },
      { html: skeletonize(BIG), isBorrowed: false },
    ]);
    await vi.waitFor(() => {
      expect(
        (
          JSON.parse(held.get("skeletons:row") ?? "{}") as Record<
            string,
            unknown
          >
        )[sized("row", 1500)],
      ).toStrictEqual({ html: skeletonize(BIG), version: "test" });
    });
  });

  it("gives each island of one part its own id prefix", async () => {
    const prefixes: Array<string> = [];
    vi.doMock("svelte/server", async (original) => {
      const actual = await original<typeof SvelteServer>();
      const render = actual.render as (
        component: unknown,
        options?: { idPrefix?: string },
      ) => ReturnType<typeof actual.render>;
      return {
        ...actual,
        render: (component: unknown, options?: { idPrefix?: string }) => {
          if (typeof options?.idPrefix === "string") {
            prefixes.push(options.idPrefix);
          }
          return render(component, options);
        },
      };
    });
    await load(false);
    const handler = server.islandsHandle();
    await page(handler, `<html><body>${KIT}</body></html>`, () => {
      const made = server.part("twice", { rows: "x".repeat(8000) });
      for (const key of ["first", "second"]) {
        part
          .scope()
          ?.adopt({
            part: made,
            key,
            render: "server",
            as: "div",
            body: raw("<p>twice</p>"),
            className: null,
            reserve: null,
            why: null,
            module: "abc123",
            hydrate: null,
            reveal: "visible",
            margin: null,
            media: null,
            prefetch: true,
            scope: null,
            context: new Map(),
            page: null,
          });
      }
    });
    vi.doUnmock("svelte/server");
    expect(prefixes).toHaveLength(2);
    expect(prefixes[1]).toBe(`${prefixes[0] ?? ""}_1`);
  });

  describe("the route map", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("decides a shell page from the route's csr, not the HTML", async () => {
      vi.stubGlobal(CSR_GLOBAL, { "/page": false });
      const html = await page(
        server.islandsHandle(),
        `<head></head><body>${KIT}</body>`,
        () => {
          record(null);
        },
      );
      expect(sent(html)).toHaveLength(1);
    });

    it("falls back to the HTML for a route it couldn't read", async () => {
      vi.stubGlobal(CSR_GLOBAL, { "/page": null });
      const html = await page(
        server.islandsHandle(),
        `<head></head><body>${KIT}</body>`,
        () => {
          record(null);
        },
      );
      expect(sent(html)).toBeNull();
    });

    it("warns once in dev when the HTML disagrees", async () => {
      await load(true);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubGlobal(CSR_GLOBAL, { "/page": true });
      const handler = server.islandsHandle();
      for (const _ of [1, 2]) {
        const html = await page(handler, "<head></head><body></body>", () => {
          record(null);
        });
        expect(sent(html)).toBeNull();
      }
      const calls = warn.mock.calls.filter(([text]) =>
        String(text).includes("csr"),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]?.[0]).toContain("/page sets csr = true");
    });
  });

  it("send each page value once per component, and keep values from around an island apart", async () => {
    const handler = server.islandsHandle();
    const instance = {};
    const marked = (values: object, own: Array<string> = []) => ({
      ...values,
      [Symbol.for("svelte-islands:scope")]: { instance, own },
    });
    const html = await page(handler, "<head></head><body></body>", () => {
      record(marked({ count: 2, item: "a" }, ["item"]));
      record(marked({ count: 2, item: "b" }, ["item"]));
      record({ count: 3 });
    });
    const islands = sent(html) ?? [];
    expect(islands[0]?.payload.scopes).toStrictEqual([{ count: 2 }]);
    expect(islands.map((island) => island.scope)).toStrictEqual([
      { count: 2, item: "a" },
      { count: 2, item: "b" },
      { count: 3 },
    ]);
    expect(islands.map((island) => island.scope?.count)).toStrictEqual([
      2, 2, 3,
    ]);
  });

  it("get the boot script, each island's values, and its named contexts but not SvelteKit's", async () => {
    const handler = server.islandsHandle();
    const html = await page(handler, "<head></head><body></body>", () => {
      record(
        { count: 2, when: new Date(0) },
        new Map<unknown, unknown>([
          ["__request__", { page: { data: { secret: "page data" } } }],
          ["label", "warm"],
          [Symbol.for("tone"), "dry"],
          [Symbol("hidden"), "secret"],
          ["helper", () => {}],
        ]),
      );
    });
    expect(html).toContain(
      '<link rel="modulepreload" href="/_app/islands.js">',
    );
    expect(html).toContain('<link rel="modulepreload" href="/_app/shared.js">');
    expect(html).toContain(
      '<script type="module" src="/_app/islands.js"></script></body>',
    );
    const [island] = sent(html) ?? [];
    expect(island?.module).toBe("abc123");
    expect(island?.scope).toStrictEqual({ count: 2, when: new Date(0) });
    expect(island?.context).toStrictEqual([
      [false, "label", "warm"],
      [true, "tone", "dry"],
    ]);
  });

  it("preload the page script's own chunks, and give the boot script the page's nonce", async () => {
    const handler = server.islandsHandle();
    const html = await page(
      handler,
      '<head><script nonce="abc">kit()</script></head><body></body>',
      () => {
        part
          .scope()
          ?.adopt({
            part: server.part("scripted", { rows: "x".repeat(8000) }),
            key: "scripted",
            render: "server",
            as: "div",
            body: raw("<p>scripted</p>"),
            className: null,
            reserve: null,
            why: null,
            module: "abc123",
            hydrate: null,
            reveal: "visible",
            margin: null,
            media: null,
            prefetch: true,
            scope: {
              [Symbol.for("svelte-islands:scope")]: {
                instance: {},
                own: [],
                script: "page-script",
                live: [],
              },
            },
            context: new Map(),
            page: () => ({
              data: {},
              form: null,
              params: {},
              url: `${ORIGIN}/page`,
              status: 200,
              route: "/page",
            }),
          });
      },
    );
    expect(html).toContain(
      '<link rel="modulepreload" href="/_app/page-script.js" data-island-script>',
    );
    expect(html).toContain(
      '<script type="module" src="/_app/islands.js" nonce="abc"></script>',
    );
  });

  it("escape the island data so it can't close its script", async () => {
    const handler = server.islandsHandle();
    const html = await page(handler, "<head></head><body></body>", () => {
      record({ text: "</script><script>alert(1)</script>" });
    });
    expect(html.match(/<\/script>/gu)?.length).toBe(2);
    expect(sent(html)?.[0]?.scope).toStrictEqual({
      text: "</script><script>alert(1)</script>",
    });
  });

  it("leave pages with SvelteKit's client alone", async () => {
    const handler = server.islandsHandle({ speculation: "prerender" });
    const html = await page(handler, `<head></head><body>${KIT}</body>`, () => {
      record({ count: 2 });
    });
    expect(sent(html)).toBeNull();
    expect(html).not.toContain("speculationrules");
  });

  it("throw in development when an island reads a function from the page", async () => {
    await load(true);
    const handler = server.islandsHandle();
    await expect(
      page(handler, "<head></head><body></body>", () => {
        record({ shout: () => "" });
      }),
    ).rejects.toThrow(/reads `shout` from the page, and it holds a function/u);
  });

  it("leave such an island as server HTML in production", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = server.islandsHandle();
    const html = await page(handler, "<head></head><body></body>", () => {
      record({ shout: () => "" });
    });
    expect(sent(html)).toBeNull();
    expect(logged).toHaveBeenCalledOnce();
  });

  it("hold the place of such an island, so the islands after it keep their elements", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = server.islandsHandle();
    let hash = "";
    const html = await page(handler, "<head></head><body></body>", () => {
      hash = record({ shout: () => "" }).hash;
      record({ count: 2 });
    });
    const text =
      /<script type="application\/json" id="svelte-islands">(.*?)<\/script>/u.exec(
        html,
      )?.[1] ?? "";
    const { islands } = part.deserialize(text) as {
      islands: Array<string | { scope: { own: object } }>;
    };
    expect(islands[0]).toBe(hash);
    expect(islands[1]).toMatchObject({ scope: { own: { count: 2 } } });
  });

  it("get speculation rules when asked, and every page gets view transitions", async () => {
    const handler = server.islandsHandle({
      speculation: "prefetch",
      viewTransitions: true,
    });
    const shell = await page(handler, "<head></head><body></body>");
    expect(shell).toContain('<script type="speculationrules">{"prefetch":');
    expect(shell).toContain("[data-sveltekit-preload-data='false']");
    expect(shell).toContain("@view-transition");
    const routed = await page(handler, `<head></head><body>${KIT}</body>`);
    expect(routed).not.toContain("speculationrules");
    expect(routed).toContain("@view-transition");
  });

  it("measure a table skeleton's rows before the first paint, only on pages that have one", async () => {
    const handler = server.islandsHandle();
    const table = await page(
      handler,
      '<head></head><body><div class="island-shell"><table><tbody><tr><td></td></tr><tr class="island-rest" style="--island-rest:9"><td></td></tr></tbody></table></div></body>',
    );
    expect(table).toMatch(
      /<script>\(\(\) => \{\n {2}const fit[\s\S]*<\/head>/u,
    );
    const plain = await page(handler, "<head></head><body><p></p></body>");
    expect(plain).not.toContain("--island-item");
  });

  it("warns once in dev when the Vite plugin isn't installed", async () => {
    vi.resetModules();
    vi.doMock("$app/env", () => ({
      dev: true,
      building: false,
      version: "test",
    }));
    server = await import("#lib/server.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = server.islandsHandle();
    for (const path of ["/one", "/two"]) {
      await handler({
        event: eventFor(path),
        resolve: async () => new Response("page"),
      });
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("islands_no_plugin");
    warn.mockRestore();
  });

  it("runs once when the handle is installed twice, and warns in dev", async () => {
    vi.resetModules();
    vi.doMock("$app/env", () => ({
      dev: true,
      building: false,
      version: "test",
    }));
    server = await import("#lib/server.js");
    vi.stubGlobal(CSR_GLOBAL, {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = server.islandsHandle();
    const event = eventFor("/page");
    const resolve = vi.fn(async () => new Response("page"));
    await handler({
      event,
      resolve: async (inner) => handler({ event: inner, resolve }),
    });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("islands_handle_twice");
    warn.mockRestore();
    vi.unstubAllGlobals();
  });

  it("make fresh parts from the fallback, without reading, outside a fresh request", async () => {
    server.islandsHandle();
    enter(eventFor("/page"));
    const read = vi.fn(() => ({ name: "Ada" }));
    const made = await server.fresh("visitor", read, { name: "guest" });
    expect(read).not.toHaveBeenCalled();
    expect(made.loaded?.value).toStrictEqual({ name: "guest" });
    expect(made.isPrivate).toBe(false);
  });

  it("leaves the query out of a part's page, so no token lands in the markup", () => {
    server.islandsHandle();
    enter(eventFor("/reset?token=secret&utm_source=mail"));
    const made = server.part("thing", { rows: "x".repeat(8000) });
    expect(made.source).toBe("/reset");
  });

  it("warns once in production when fresh islands can't render, however many pages fail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = server.islandsHandle();
    for (const page of ["/one", "/two", "/three"]) {
      await handler({
        event: eventFor(`/_parts/fresh?u=${page}`, {
          fetcher: async () => new Response(null, { status: 500 }),
        }),
        resolve: async () => new Response("page"),
      });
    }
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("doesn't warn when a fresh request names a page that doesn't exist", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = server.islandsHandle();
    const response = await handler({
      event: eventFor("/_parts/fresh?u=/nowhere", {
        fetcher: async () => new Response(null, { status: 404 }),
      }),
      resolve: async () => new Response("page"),
    });
    expect(response.status).toBe(502);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  function freshRender(islands: number) {
    return vi.fn(async (target: URL, init: RequestInit) => {
      enter(
        eventFor(target.href, {
          headers: Object.fromEntries(new Headers(init.headers)),
        }),
      );
      for (let index = 0; index < islands; index++) {
        part
          .scope()
          ?.adopt({
            part: server.part("cart", { items: 2 }),
            key: `cart-${index}`,
            render: "fresh",
            as: "div",
            body: raw("<p>2 items</p>"),
            className: null,
            reserve: null,
            why: null,
            module: null,
            hydrate: null,
            reveal: "visible",
            margin: null,
            media: null,
            prefetch: true,
            scope: null,
            context: new Map(),
            page: null,
          });
      }
      return new Response("page");
    });
  }

  async function askFresh(
    handler: ReturnType<Server["islandsHandle"]>,
    page: string,
    fetcher: ReturnType<typeof freshRender>,
  ) {
    return handler({
      event: eventFor(`/_parts/fresh?u=${page}`, { fetcher }),
      resolve: async () => new Response("page"),
    });
  }

  it("stop rendering a page for fresh requests once it showed no fresh islands", async () => {
    const handler = server.islandsHandle();
    const fetcher = freshRender(0);
    expect((await askFresh(handler, "/about", fetcher)).status).toBe(200);
    expect((await askFresh(handler, "/about", fetcher)).status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("give up on a page that takes too long to render, and free its turn", async () => {
    const handler = server.islandsHandle({
      rebuild: { concurrency: 1, queue: 0, timeout: 5 },
    });
    const stuck = vi.fn(async () => new Promise<Response>(() => {}));
    expect((await askFresh(handler, "/slow", stuck)).status).toBe(502);
    expect((await askFresh(handler, "/about", freshRender(0))).status).toBe(
      200,
    );
  });

  it("keep answering a page that has fresh islands, even when the queue is full", async () => {
    const handler = server.islandsHandle({
      rebuild: { concurrency: 1, queue: 0 },
    });
    const cart = freshRender(1);
    expect((await askFresh(handler, "/shop", cart)).status).toBe(200);
    let open = () => {};
    const stuck = vi.fn(
      async () =>
        new Promise<Response>((resolve) => {
          open = () => {
            resolve(new Response("page"));
          };
        }),
    );
    const waiting = askFresh(handler, "/unknown", stuck);
    await vi.waitFor(() => {
      expect(stuck).toHaveBeenCalled();
    });
    expect((await askFresh(handler, "/other", freshRender(0))).status).toBe(
      503,
    );
    const known = await askFresh(handler, "/shop", cart);
    expect(known.status).toBe(200);
    expect(await known.text()).toContain("2 items");
    open();
    await waiting;
  });

  it("render at most the rebuild concurrency for a flood of unknown pages", async () => {
    const handler = server.islandsHandle();
    let running = 0;
    let most = 0;
    const fetcher = vi.fn(async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return new Response("page");
    });
    const responses = await Promise.all(
      Array.from({ length: 200 }, async (_, index) =>
        askFresh(handler, `/flood/${index}`, fetcher),
      ),
    );
    const statuses = responses.map(({ status }) => status);
    expect(most).toBe(4);
    expect(fetcher).toHaveBeenCalledTimes(36);
    expect(statuses.filter((status) => status === 503)).toHaveLength(164);
    expect(
      responses.every(
        ({ headers }) => headers.get("cache-control") === "private, no-store",
      ),
    ).toBe(true);
  });

  it("answer a fresh request for a page outside the site with 404", async () => {
    const handler = server.islandsHandle();
    const response = await handler({
      event: eventFor("/_parts/fresh?u=https://elsewhere.test/"),
      resolve: async () => new Response("page"),
    });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("fresh islands with a reader", () => {
  let server: Server;
  let part: typeof PartModule;
  let enter: (event: RequestEvent) => void;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("$app/env", () => ({
      dev: false,
      building: false,
      version: "test",
    }));
    server = await import("#lib/server.js");
    part = await import("#lib/part.js");
    ({ enter } = await import("../stubs/server.js"));
  });

  type Cart = { items: number };

  function counted() {
    const renders = { count: 0 };
    const body = createRawSnippet(
      (value: () => Cart, scope: () => { label: string } | undefined) => ({
        render: () => {
          renders.count++;
          return `<p>${scope()?.label ?? "none"}: ${value().items} items</p>`;
        },
      }),
    );
    server.registerFresh({ cart01: async () => ({ body }) });
    return { body, renders };
  }

  async function tokensFrom(
    read: Parameters<Server["fresh"]>[1],
    {
      islands = 1,
      scope = { label: "Cart" },
      module = "cart01",
    }: { islands?: number; scope?: object | null; module?: string } = {},
  ) {
    enter(eventFor("/shop"));
    const tokens: Array<string | null> = [];
    for (let index = 0; index < islands; index++) {
      const made = await server.fresh("cart", read, { items: 0 });
      const adopted = part
        .scope()
        ?.adopt({
          part: made,
          key: `cart-${index}`,
          render: "fresh",
          as: "div",
          body: raw("<p>0 items</p>"),
          className: null,
          reserve: null,
          why: null,
          module,
          hydrate: null,
          reveal: "visible",
          margin: null,
          media: null,
          prefetch: true,
          scope,
          context: new Map(),
          page: null,
        });
      tokens.push(adopted?.token ?? null);
    }
    return tokens;
  }

  async function ask(
    handler: ReturnType<Server["islandsHandle"]>,
    tokens: ReadonlyArray<string | null>,
    { method = "POST" }: { method?: "GET" | "POST" } = {},
  ) {
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }));
    const query = tokens
      .map((token) => `&t=${encodeURIComponent(token ?? "")}`)
      .join("");
    const event =
      method === "GET"
        ? eventFor(`/_parts/fresh?u=/shop${query}`, { fetcher })
        : eventFor("/_parts/fresh", { fetcher, method: "POST" });
    if (method === "POST") {
      Object.assign(event, {
        request: new Request(event.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ u: "/shop", t: tokens }),
        }),
      });
    }
    const response = await handler({
      event,
      resolve: async () => new Response("page"),
    });
    const found =
      response.status === 200
        ? (part.deserialize(await response.text()) as Array<{
            key: string;
            html: string;
          }>)
        : null;
    return {
      response,
      found,
      isWholePage: fetcher.mock.calls.length > 0 || response.status !== 200,
    };
  }

  it("runs one reader and renders one island, without rendering the page again", async () => {
    const read = vi.fn(() => ({ items: 3 }));
    const cart = server.reader(read);
    const handler = server.islandsHandle({ key: "test", readers: { cart } });
    const { renders } = counted();
    const tokens = await tokensFrom(cart);
    expect(read).not.toHaveBeenCalled();
    renders.count = 0;
    const { found, isWholePage } = await ask(handler, tokens);
    expect(isWholePage).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    expect(renders.count).toBe(1);
    expect(found?.map((island) => island.key)).toStrictEqual(["cart-0"]);
    expect(found?.[0]?.html).toContain("Cart: 3 items");
  });

  it("gives up on a reader that takes too long", async () => {
    const cart = server.reader(
      async () => new Promise<{ items: number }>(() => {}),
    );
    const handler = server.islandsHandle({
      key: "test",
      readers: { cart },
      rebuild: { timeout: 5 },
    });
    counted();
    const tokens = await tokensFrom(cart);
    const { response, isWholePage } = await ask(handler, tokens);
    expect(response.status).toBe(502);
    expect(isWholePage).toBe(true);
  });

  it("runs a reader once for every island that uses it", async () => {
    const read = vi.fn(() => ({ items: 5 }));
    const cart = server.reader(read);
    const handler = server.islandsHandle({ key: "test", readers: { cart } });
    const { renders } = counted();
    const tokens = await tokensFrom(cart, { islands: 2 });
    renders.count = 0;
    const { found } = await ask(handler, tokens);
    expect(read).toHaveBeenCalledTimes(1);
    expect(renders.count).toBe(2);
    expect(found?.map((island) => island.key)).toStrictEqual([
      "cart-0",
      "cart-1",
    ]);
  });

  it("gives a reader the visitor's request and the page's URL", async () => {
    const read = vi.fn((event: RequestEvent, page: URL) => ({
      items:
        event.url.pathname === "/_parts/fresh" && page.pathname === "/shop"
          ? 1
          : 0,
    }));
    const cart = server.reader(read);
    const handler = server.islandsHandle({ key: "test", readers: { cart } });
    counted();
    const { found } = await ask(handler, await tokensFrom(cart));
    expect(found?.[0]?.html).toContain("Cart: 1 items");
  });

  it("ignores tokens in a query, so they never end up in a URL", async () => {
    const read = vi.fn(() => ({ items: 4 }));
    const cart = server.reader(read);
    const handler = server.islandsHandle({ key: "test", readers: { cart } });
    counted();
    const tokens = await tokensFrom(cart);
    const { isWholePage } = await ask(handler, tokens, { method: "GET" });
    expect(isWholePage).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses a body over 64 KiB without reading all of it", async () => {
    const handler = server.islandsHandle({ key: "test" });
    const pulled = { count: 0 };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled.count++;
        controller.enqueue(new Uint8Array(16 * 1024).fill(32));
      },
    });
    const event = eventFor("/_parts/fresh", { method: "POST" });
    Object.assign(event, {
      request: new Request(event.url, {
        method: "POST",
        body,
        duplex: "half",
      } as RequestInit),
    });
    const response = await handler({
      event,
      resolve: async () => new Response("page"),
    });
    expect(response.status).toBe(404);
    expect(pulled.count).toBeLessThan(10);
  });

  it("renders the whole page when a token was changed", async () => {
    const read = vi.fn(() => ({ items: 3 }));
    const cart = server.reader(read);
    const handler = server.islandsHandle({ key: "test", readers: { cart } });
    counted();
    const token = (await tokensFrom(cart))[0] ?? "";
    const [payload = "", signature = ""] = token.split(".", 2);
    const changed = Buffer.from(
      Buffer.from(payload, "base64url")
        .toString("utf8")
        .replace("Cart", "Evil"),
      "utf8",
    ).toString("base64url");
    const { isWholePage } = await ask(handler, [`${changed}.${signature}`]);
    expect(isWholePage).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it("accepts an older key while it rotates, and refuses it after", async () => {
    const cart = server.reader(() => ({ items: 2 }));
    server.islandsHandle({ key: "old", readers: { cart } });
    counted();
    const tokens = await tokensFrom(cart);
    const rotating = server.islandsHandle({
      key: ["new", "old"],
      readers: { cart },
    });
    expect((await ask(rotating, tokens)).isWholePage).toBe(false);
    const rotated = server.islandsHandle({ key: "new", readers: { cart } });
    expect((await ask(rotated, tokens)).isWholePage).toBe(true);
  });

  it("renders the whole page when any island has no token", async () => {
    const cart = server.reader(() => ({ items: 2 }));
    const handler = server.islandsHandle({ key: "test", readers: { cart } });
    counted();
    const token = (await tokensFrom(cart))[0] ?? "";
    expect((await ask(handler, [token, "nonsense"])).isWholePage).toBe(true);
    expect((await ask(handler, [])).isWholePage).toBe(true);
    expect(
      (
        await ask(
          handler,
          Array.from({ length: 65 }, () => token),
        )
      ).isWholePage,
    ).toBe(true);
  });

  it("gives no token to an island whose read isn't an exported reader", async () => {
    const cart = server.reader(() => ({ items: 2 }));
    server.islandsHandle({ key: "test", readers: { cart } });
    counted();
    expect(await tokensFrom(() => ({ items: 2 }))).toStrictEqual([null]);
    expect(await tokensFrom(server.reader(() => ({ items: 2 })))).toStrictEqual(
      [null],
    );
  });

  it("gives no token when the island's code isn't registered, or its scope can't be sent", async () => {
    const cart = server.reader(() => ({ items: 2 }));
    server.islandsHandle({ key: "test", readers: { cart } });
    counted();
    expect(await tokensFrom(cart, { module: "elsewhere" })).toStrictEqual([
      null,
    ]);
    expect(
      await tokensFrom(cart, { scope: { label: () => "Cart" } }),
    ).toStrictEqual([null]);
  });

  it("warns once in production when no key is set, since each server makes up its own", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cart = server.reader(() => ({ items: 2 }));
    server.islandsHandle({ readers: { cart } });
    counted();
    await tokensFrom(cart);
    await tokensFrom(cart);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("islands_fresh_key");
    warn.mockRestore();
  });

  it("keeps the signed scope of a typical island under 1 KiB", async () => {
    const cart = server.reader(() => ({ items: 2 }));
    server.islandsHandle({ key: "test", readers: { cart } });
    counted();
    const [found] = await tokensFrom(cart, {
      scope: { label: "Cart", currency: "USD", locale: "en-US", count: 3 },
    });
    expect(found?.length).toBeLessThan(1024);
  });
});

describe("tracing", () => {
  type Recorded = {
    name: string;
    attributes: Record<string, unknown>;
    parent: unknown;
    isEnded: boolean;
  };
  const PARENT = { name: "sveltekit.handle" };
  let spans: Array<Recorded>;
  let isLoaded: boolean;
  let server: Server;
  let enter: (event: RequestEvent) => void;

  beforeEach(async () => {
    spans = [];
    isLoaded = false;
    vi.resetModules();
    vi.doMock("$app/env", () => ({
      dev: false,
      building: false,
      version: "test",
    }));
    vi.doMock("@opentelemetry/api", () => {
      isLoaded = true;
      return {
        SpanStatusCode: { ERROR: 2 },
        context: {
          active: () => null,
          with: (_: unknown, run: () => unknown) => run(),
        },
        trace: {
          setSpan: (_: unknown, span: unknown) => span,
          getTracer: () => ({
            startSpan(
              name: string,
              { attributes }: { attributes: Record<string, unknown> },
              parent: unknown,
            ) {
              const span: Recorded = {
                name,
                attributes: { ...attributes },
                parent,
                isEnded: false,
              };
              spans.push(span);
              return {
                setAttribute(key: string, value: unknown) {
                  span.attributes[key] = value;
                },
                end() {
                  span.isEnded = true;
                },
                recordException() {},
                setStatus() {},
              };
            },
          }),
        },
      };
    });
    server = await import("#lib/server.js");
    ({ enter } = await import("../stubs/server.js"));
  });

  function traced(path: string, options?: Parameters<typeof eventFor>[1]) {
    return {
      ...eventFor(path, options),
      tracing: { enabled: true, root: PARENT, current: PARENT },
    } as unknown as RequestEvent;
  }

  it("records the page and each part under SvelteKit's span", async () => {
    const handler = server.islandsHandle();
    const event = traced("/page");
    await handler({
      event,
      resolve: async (_, options) => {
        enter(event);
        server.part("rows", { rows: "x".repeat(100) });
        return new Response(
          await options?.transformPageChunk?.({
            html: "<head></head><body></body>",
            done: true,
          }),
        );
      },
    });
    expect(spans.map((span) => span.name)).toStrictEqual([
      "svelte-islands.part.serialize",
      "svelte-islands.page",
    ]);
    expect(spans.every((span) => span.parent === PARENT && span.isEnded)).toBe(
      true,
    );
    expect(spans[0]?.attributes).toMatchObject({
      "svelte-islands.part.serialize.name": "rows",
      "svelte-islands.part.serialize.bytes": expect.any(Number) as number,
    });
    expect(spans[1]?.attributes).toMatchObject({
      "svelte-islands.page.islands": 0,
      "svelte-islands.page.external_bytes": expect.any(Number) as number,
      "svelte-islands.page.shell": true,
    });
  });

  it("records each fresh request with its outcome", async () => {
    const handler = server.islandsHandle();
    for (let turn = 0; turn < 2; turn++) {
      await handler({
        event: traced("/_parts/fresh?u=/empty"),
        resolve: async () => new Response("page"),
      });
    }
    expect(
      spans.map((span) => span.attributes["svelte-islands.fresh.outcome"]),
    ).toStrictEqual(["ran", "barren"]);
    expect(spans[0]?.attributes["svelte-islands.fresh.page"]).toBe("/empty");
  });

  it("loads nothing when SvelteKit's tracing is off", async () => {
    const handler = server.islandsHandle();
    const event = eventFor("/page");
    await handler({
      event,
      resolve: async () => {
        enter(event);
        server.part("rows", { rows: "x".repeat(100) });
        return new Response("page");
      },
    });
    expect(isLoaded).toBe(false);
    expect(spans).toStrictEqual([]);
  });
});
