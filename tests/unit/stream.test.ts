import type { RequestEvent } from "@sveltejs/kit";
import type { Snippet } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as PartModule from "#lib/part.js";
import type * as ServerModule from "#lib/server.js";

const ORIGIN = "https://site.test";
const NONCE = "n0nce";
const ASYNC_COMPONENT = "./async/streamed.svelte";

function eventFor(path: string) {
  const url = new URL(path, ORIGIN);
  return {
    url,
    locals: {},
    tracing: { enabled: false },
    route: { id: url.pathname },
    isDataRequest: false,
    request: new Request(url),
    fetch: async () => new Response("{}"),
    cookies: { get: () => {}, getAll: () => [] },
  } as unknown as RequestEvent;
}

describe("streamed islands", () => {
  let server: typeof ServerModule;
  let part: typeof PartModule;
  let enter: (event: RequestEvent) => void;
  let slow: Snippet<[never]>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.doMock("$app/env", () => ({ dev: false, building: false }));
    server = await import("#lib/server.js");
    part = await import("#lib/part.js");
    ({ enter } = await import("../stubs/server.js"));
    const component = (await import(/* @vite-ignore */ ASYNC_COMPONENT)) as {
      slow: Snippet<[never]>;
    };
    slow = component.slow;
  });

  function island(name: string, value: Record<string, unknown>) {
    const made = server.part(name, value);
    const adopted = part
      .scope()
      ?.adopt({
        part: made,
        key: name,
        render: "streamed",
        as: "div",
        body: slow,
        className: null,
        why: null,
        module: null,
        hydrate: null,
        reveal: "eager",
        margin: null,
        media: null,
        prefetch: true,
        scope: null,
        context: new Map(),
        page: null,
      });
    return adopted?.html ?? "";
  }

  async function respond(
    fill: () => string,
    {
      streamTimeout = 1000,
      type = "text/html",
      body,
    }: {
      streamTimeout?: number;
      type?: string;
      body?: (html: string) => BodyInit;
    } = {},
  ) {
    const handler = server.islandsHandle({ streamTimeout });
    const event = eventFor("/page");
    enter(event);
    const inner = fill();
    const html = `<html><head><script nonce="${NONCE}">kit()</script></head><body>${inner}</body></html>`;
    return handler({
      event,
      resolve: async (_, options) => {
        const page =
          (await options?.transformPageChunk?.({ html, done: true })) ?? "";
        return new Response(body?.(page) ?? page, {
          headers: {
            "content-type": type,
            "content-length": String(page.length),
            etag: 'W/"page"',
          },
        });
      },
    });
  }

  function templates(text: string) {
    return text
      .slice(text.indexOf("</html>"))
      .matchAll(
        /<template data-island-for="([^"]+)"([^>]*)>(.*?)<\/template>/gsu,
      )
      .map(([, file, attributes = "", content = ""]) => ({
        file,
        attributes,
        content,
      }))
      .toArray();
  }

  it("sends a skeleton in place, then each island's HTML after the page as it finishes", async () => {
    let first = "";
    let second = "";
    const response = await respond(() => {
      first = island("slow", { text: "slow", delay: 40 });
      second = island("quick", { text: "quick", delay: 0 });
      return `${first}${second}`;
    });
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("etag")).toBeNull();
    expect(first).toMatch(
      /^<div class="island" data-island="[^"]+" data-island-state="deferred" data-island-file="~[\w-]+" aria-busy="true"><div class="island-shell"/u,
    );
    const text = await response.text();
    const page = text.slice(0, text.indexOf("</html>"));
    expect(page).toContain(
      `<script nonce="${NONCE}">globalThis.__svelteIslandsStream`,
    );
    expect(page).not.toContain("<p>");
    const sent = templates(text);
    expect(
      sent.map(({ content }) => content.replaceAll(/<!--.*?-->/gu, "")),
    ).toStrictEqual(["<p>quick</p>", "<p>slow</p>"]);
    const files = [second, first].map(
      (html) => /data-island-file="([^"]+)"/u.exec(html)?.[1],
    );
    expect(sent.map(({ file }) => file)).toStrictEqual(files);
    for (const file of files) {
      expect(text).toContain(
        `</template><script nonce="${NONCE}">__svelteIslandsStream(${JSON.stringify(file)})</script>`,
      );
    }
  });

  it("sends a failure marker when the render throws or takes too long", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await respond(
      () =>
        `${island("broken", { text: "x", delay: 0, fails: true })}${island("late", { text: "x", delay: 500 })}`,
      { streamTimeout: 30 },
    );
    const sent = templates(await response.text());
    expect(
      sent.map(({ attributes, content }) => [attributes, content]),
    ).toStrictEqual([
      [" data-island-failed", ""],
      [" data-island-failed", ""],
    ]);
    expect(
      errors.mock.calls.map(([message]) => String(message).split("\n", 1)[0]),
    ).toStrictEqual(["islands_stream_failed", "islands_stream_failed"]);
    expect(String(errors.mock.calls[1]?.[1])).toContain(
      "streamTimeout (30 ms)",
    );
  });

  it("tracks the parts an island reads after an await", async () => {
    const made: Array<PartModule.Part> = [];
    const response = await respond(() => {
      const read = server.part("other", { rows: "x".repeat(8000) });
      made.push(read);
      return island("reader", { text: "read", delay: 5, reads: read });
    });
    const [other] = made;
    const [sent] = templates(await response.text());
    expect(sent?.content).toContain("read true");
    expect(sent?.attributes).toContain(
      `data-island-needs="${JSON.stringify([[other?.hash, other?.source, other?.bytes]]).replaceAll('"', "&quot;")}"`,
    );
  });

  it("keeps the island's HTML out of SvelteKit's own streamed chunks", async () => {
    const encoder = new TextEncoder();
    const response = await respond(
      () => island("slow", { text: "slow", delay: 20 }),
      {
        body: (page) =>
          new ReadableStream({
            async start(controller) {
              const half = Math.floor(page.length / 2);
              controller.enqueue(encoder.encode(page.slice(0, half)));
              await new Promise((resolve) => setTimeout(resolve, 40));
              controller.enqueue(encoder.encode(page.slice(half)));
              controller.enqueue(
                encoder.encode("<script>kit.resolve(1)</script>"),
              );
              await new Promise((resolve) => setTimeout(resolve, 20));
              controller.enqueue(
                encoder.encode("<script>kit.resolve(2)</script>"),
              );
              controller.close();
            },
          }),
      },
    );
    const text = await response.text();
    const end = text.indexOf("</html>");
    expect(text.indexOf("<template")).toBeGreaterThan(end);
    expect(text).toContain("<script>kit.resolve(1)</script>");
    expect(text).toContain("<script>kit.resolve(2)</script>");
    expect(templates(text)).toHaveLength(1);
  });

  it("leaves responses that aren't HTML alone", async () => {
    const response = await respond(
      () => island("slow", { text: "slow", delay: 0 }),
      { type: "application/json" },
    );
    expect(response.headers.get("content-length")).not.toBeNull();
    expect(await response.text()).not.toContain("<template");
  });
});
