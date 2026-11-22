import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Want } from "#lib/runtime.js";
import Unrolled from "./unrolled.svelte";

const fake = vi.hoisted(() => ({
  wanted: new Set<(want: Want) => void>(),
  observers: [] as Array<{
    near: (isIntersecting: boolean) => void;
    isConnected: boolean;
  }>,
  frames: new Map<number, FrameRequestCallback>(),
  frame: 0,
}));

vi.mock("#lib/runtime.js", () => ({
  whenWanted: (run: (want: Want) => void) => {
    fake.wanted.add(run);
    return () => {
      fake.wanted.delete(run);
    };
  },
}));

vi.mock("#lib/skeletons.js", () => ({
  shaper: async () => () => '<span class="island-bone"></span>',
}));

function frames() {
  for (let round = 0; round < 50 && fake.frames.size > 0; round++) {
    const runs = fake.frames.values().toArray();
    fake.frames.clear();
    for (const run of runs) {
      run(0);
    }
  }
}

function want(kind: Want) {
  for (const run of fake.wanted) {
    run(kind);
  }
}

function rowsOf(target: Element) {
  return target.querySelectorAll(".row:not(.island-skeleton)").length;
}

function shown(total: number) {
  const target = document.createElement("div");
  document.body.append(target);
  const instance = mount(Unrolled, { target, props: { total } });
  flushSync();
  return { target, instance };
}

beforeEach(() => {
  document.body.replaceChildren();
  fake.wanted.clear();
  fake.observers.length = 0;
  fake.frames.clear();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly entry: {
        near: (isIntersecting: boolean) => void;
        isConnected: boolean;
      };

      constructor(seen: (entries: Array<{ isIntersecting: boolean }>) => void) {
        this.entry = {
          near: (isIntersecting) => {
            seen([{ isIntersecting }]);
          },
          isConnected: true,
        };
        fake.observers.push(this.entry);
      }

      observe() {}

      disconnect() {
        this.entry.isConnected = false;
      }
    },
  );
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    fake.frame++;
    fake.frames.set(fake.frame, run);
    return fake.frame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    fake.frames.delete(id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("unroll", () => {
  it("renders the first rows, with a hidden skeleton row copied from the last one", async () => {
    const { target, instance } = shown(100);
    expect(rowsOf(target)).toBe(3);
    const tail = target.querySelector("li:last-child");
    expect(tail?.className).toBe("row island-skeleton");
    expect(tail?.getAttribute("aria-hidden")).toBe("true");
    await vi.waitFor(() => {
      expect(tail?.getHTML()).toBe('<span class="island-bone"></span>');
    });
    void unmount(instance);
  });

  it("grows a frame at a time once the reader nears the end, and stops at the total", () => {
    const { target, instance } = shown(100);
    fake.observers[0]?.near(true);
    expect(fake.frames.size).toBe(1);
    const [first] = fake.frames.values();
    fake.frames.clear();
    first?.(0);
    expect(rowsOf(target)).toBeGreaterThan(3);
    expect(rowsOf(target)).toBeLessThan(100);
    frames();
    expect(rowsOf(target)).toBe(100);
    expect(fake.frames.size).toBe(0);
    void unmount(instance);
  });

  it("stops growing when the reader scrolls away", () => {
    const { target, instance } = shown(100);
    fake.observers[0]?.near(true);
    fake.observers[0]?.near(false);
    frames();
    expect(rowsOf(target)).toBe(3);
    void unmount(instance);
  });

  it("grows for find in page, and renders everything at once to print", () => {
    const found = shown(100);
    want("find");
    frames();
    expect(rowsOf(found.target)).toBe(100);
    void unmount(found.instance);
    const printed = shown(100);
    want("print");
    expect(rowsOf(printed.target)).toBe(100);
    void unmount(printed.instance);
  });

  it("lets go of the observer, the page, and the next frame when it's removed", () => {
    const { instance } = shown(100);
    fake.observers[0]?.near(true);
    void unmount(instance);
    flushSync();
    expect(fake.observers[0]?.isConnected).toBe(false);
    expect(fake.wanted.size).toBe(0);
    expect(fake.frames.size).toBe(0);
  });
});
