import type { Component } from "svelte";
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";

const ORDERED = "./async/ordered.svelte";

describe("server rendering order", () => {
  it("starts components in page order across awaits, so a shell page can pair its islands with their elements in order", async () => {
    const { default: Ordered } = (await import(ORDERED)) as {
      default: Component<{ log: Array<string> }>;
    };
    const log: Array<string> = [];
    const { body } = await render(Ordered, { props: { log } });
    const order = body
      .matchAll(/<i>([^<]*)<\/i>/gu)
      .map(([, name]) => name)
      .toArray();
    expect(log).toStrictEqual(["awaited", "after", "each 20", "each 0"]);
    expect(order).toStrictEqual(log);
  });
});
