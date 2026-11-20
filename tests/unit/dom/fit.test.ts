import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const heights = new WeakMap<Element, number>();
const tops = new WeakMap<Element, number>();
const frames: Array<FrameRequestCallback> = [];

function rect(top: number, height: number) {
  return DOMRect.fromRect({ x: 0, y: top, width: 100, height });
}

function stack(rows: Iterable<Element>, sizes: Array<number>, gap = 0) {
  let top = 0;
  for (const [at, row] of [...rows].entries()) {
    const height = sizes[at] ?? sizes.at(-1) ?? 0;
    tops.set(row, top);
    heights.set(row, height);
    top += height + gap;
  }
}

async function fresh() {
  vi.resetModules();
  return import("#lib/fit.js");
}

function frame() {
  for (const run of frames.splice(0)) {
    run(0);
  }
}

function island(inner: string, width = 640) {
  const container = document.createElement("main");
  Object.defineProperty(container, "clientWidth", { value: width });
  container.innerHTML = `<div class="island"><div class="island-shell">${inner}</div></div>`;
  document.body.append(container);
  const target = container.firstElementChild as HTMLElement;
  const shell = target.firstElementChild as HTMLElement;
  return { target, shell };
}

function authored() {
  const style = document.createElement("style");
  style.textContent = ".authored .island-rest { --island-item: 0px }";
  document.head.append(style);
}

async function learned(
  fit: Awaited<ReturnType<typeof fresh>>,
  skeleton: number,
  content: number,
  width = 640,
) {
  const { target, shell } = island("<p>a</p>", width);
  fit.fitShell(shell, "cart");
  frame();
  heights.set(target, skeleton);
  const before = fit.measureShell(target);
  expect(before).not.toBeNull();
  heights.set(target, content);
  if (before != null) {
    await fit.learnFit("cart", target, before);
  }
}

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  document.head.replaceChildren();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return rect(tops.get(this) ?? 0, heights.get(this) ?? 0);
    },
  );
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    frames.push(run);
    return frames.length;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  frames.length = 0;
});

describe("fitting a skeleton", () => {
  it("leaves a skeleton it knows nothing about alone", async () => {
    const fit = await fresh();
    const { shell } = island("<p>a</p>");
    fit.fitShell(shell, "cart");
    frame();
    expect(frames).toHaveLength(0);
    expect(shell.dataset.islandPad).toBeUndefined();
  });

  it("grows a skeleton by what the content added last time", async () => {
    const fit = await fresh();
    await learned(fit, 100, 160);
    const { shell } = island("<p>a</p>");
    fit.fitShell(shell, "cart");
    frame();
    expect(shell.dataset.islandPad).toBe("60");
    expect(shell.querySelector("p")?.style.paddingBlockEnd).toBe("60px");
  });

  it("closes in on the right height without overshooting", async () => {
    const fit = await fresh();
    await learned(fit, 100, 160);
    await learned(fit, 150, 160);
    const { shell } = island("<p>a</p>");
    fit.fitShell(shell, "cart");
    frame();
    expect(shell.dataset.islandPad).toBe("65");
  });

  it("shrinks a pad that grew too big, and drops it once it's gone", async () => {
    const fit = await fresh();
    await learned(fit, 100, 160);
    await learned(fit, 160, 100);
    const { shell } = island("<p>a</p>");
    fit.fitShell(shell, "cart");
    frame();
    expect(shell.dataset.islandPad).toBe("30");
    await learned(fit, 130, 70);
    const { shell: next } = island("<p>a</p>");
    fit.fitShell(next, "cart");
    frame();
    expect(next.dataset.islandPad).toBeUndefined();
    expect(next.querySelector("p")?.style.paddingBlockEnd).toBe("");
  });

  it("keeps a pad per width, since text wraps differently", async () => {
    const fit = await fresh();
    await learned(fit, 100, 300, 320);
    const narrow = island("<p>a</p>", 320);
    const wide = island("<p>a</p>", 1280);
    fit.fitShell(narrow.shell, "cart");
    fit.fitShell(wide.shell, "cart");
    frame();
    expect(narrow.shell.dataset.islandPad).toBe("200");
    expect(wide.shell.dataset.islandPad).toBe("0");
  });

  it("adds a block after inline content, and pads block content", async () => {
    const fit = await fresh();
    await learned(fit, 100, 140);
    const inline = island("<span>a</span>");
    const block = island('<p style="padding-block-end: 10px">a</p>');
    fit.fitShell(inline.shell, "cart");
    fit.fitShell(block.shell, "cart");
    frame();
    const spacer = inline.shell.lastElementChild as HTMLElement;
    expect(spacer.className).toBe("island-pad");
    expect(spacer.style.blockSize).toBe("40px");
    expect(block.shell.querySelector("p")?.style.paddingBlockEnd).toBe("50px");
  });

  it("fits a skeleton once", async () => {
    const fit = await fresh();
    await learned(fit, 100, 140);
    const { shell } = island("<span>a</span>");
    fit.fitShell(shell, "cart");
    frame();
    fit.fitShell(shell, "cart");
    frame();
    expect(shell.querySelectorAll(".island-pad")).toHaveLength(1);
  });

  it("never fits the placeholder bars", async () => {
    const fit = await fresh();
    await learned(fit, 100, 140);
    const { target, shell } = island(
      '<div class="island-fallback"><span class="island-line"></span></div>',
    );
    fit.fitShell(shell, "cart");
    frame();
    expect(shell.dataset.islandPad).toBeUndefined();
    expect(fit.measureShell(target)).toBeNull();
  });

  it("caps the pad", async () => {
    const fit = await fresh();
    await learned(fit, 0, 1_000_000);
    const { shell } = island("<p>a</p>");
    fit.fitShell(shell, "cart");
    frame();
    expect(shell.dataset.islandPad).toBe("4000");
  });

  it("remembers across page loads, and survives a broken store", async () => {
    await learned(await fresh(), 100, 125);
    const fit = await fresh();
    const { shell } = island("<p>a</p>");
    fit.fitShell(shell, "cart");
    frame();
    expect(shell.dataset.islandPad).toBe("25");
    localStorage.setItem("svelte-islands:fits", "{broken");
    const after = await fresh();
    const next = island("<p>a</p>");
    after.fitShell(next.shell, "cart");
    frame();
    expect(next.shell.dataset.islandPad).toBeUndefined();
  });

  it("measures the rows a table left out at the height its rows had", async () => {
    const fit = await fresh();
    const { target } = island(
      "<table><tbody><tr><td>a</td></tr><tr><td>b</td></tr><tr><td>c</td></tr></tbody></table>",
    );
    stack(target.querySelectorAll("tr"), [40, 41, 52]);
    await fit.learnFit("rows", target, {
      height: 0,
      pad: 0,
      width: 10,
      rest: 0,
      item: 0,
    });
    const { shell } = island(
      '<table><tbody><tr><td></td></tr><tr class="island-rest" style="--island-rest:30"><td></td></tr></tbody></table>',
    );
    fit.fitShell(shell, "rows");
    frame();
    expect(
      shell
        .querySelector<HTMLElement>(".island-rest")
        ?.style.getPropertyValue("--island-item"),
    ).toBe("40.5px");
  });
});

describe("a table seen for the first time", () => {
  it("gives the left-out rows the room each row the skeleton shows takes", async () => {
    const fit = await fresh();
    const { shell } = island(
      '<table><tbody><tr><td></td></tr><tr><td></td></tr><tr><td></td></tr><tr><td></td></tr><tr class="island-rest" style="--island-rest:30"><td></td></tr></tbody></table>',
    );
    stack(
      [...shell.querySelectorAll("tr")].filter((row) => row.className === ""),
      [35, 44, 36, 36],
      2,
    );
    fit.fitShell(shell, "rows");
    frame();
    const rest = shell.querySelector<HTMLElement>(".island-rest");
    expect(rest?.style.getPropertyValue("--island-item")).toBe("40.3px");
  });

  it("prefers the rows it measured in the content last time", async () => {
    const fit = await fresh();
    const { target } = island(
      "<table><tbody><tr><td>a</td></tr><tr><td>b</td></tr></tbody></table>",
    );
    stack(target.querySelectorAll("tr"), [48]);
    await fit.learnFit("rows", target, {
      height: 0,
      pad: 0,
      width: 10,
      rest: 0,
      item: 0,
    });
    const { shell } = island(
      '<table><tbody><tr><td></td></tr><tr class="island-rest" style="--island-rest:30;--island-item:36px"><td></td></tr></tbody></table>',
    );
    fit.fitShell(shell, "rows");
    frame();
    expect(
      shell
        .querySelector<HTMLElement>(".island-rest")
        ?.style.getPropertyValue("--island-item"),
    ).toBe("48px");
  });

  it("measures the same way before the first paint", async () => {
    const { ROWS } = await import("#lib/inline.js");
    const { shell } = island(
      '<table><tbody><tr><td></td></tr><tr><td></td></tr><tr><td></td></tr><tr><td></td></tr><tr class="island-rest" style="--island-rest:30"><td></td></tr></tbody></table><table class="authored"><tbody><tr class="island-rest" style="--island-rest:4"><td></td></tr></tbody></table>',
    );
    stack(
      [...shell.querySelectorAll("tr")].filter((row) => row.className === ""),
      [35, 44, 36, 36],
      2,
    );
    authored();
    // eslint-disable-next-line ts/no-implied-eval, ts/no-unsafe-call, no-new-func
    new Function(ROWS)();
    frame();
    const [measured, theirs] =
      shell.querySelectorAll<HTMLElement>(".island-rest");
    expect(measured?.style.getPropertyValue("--island-item")).toBe("40.3px");
    expect(theirs?.style.getPropertyValue("--island-item")).toBe("");
  });
});

describe("learning a table", () => {
  it("counts the new row height once, not in the pad as well", async () => {
    const fit = await fresh();
    const { target, shell } = island(
      '<table><tbody><tr><td></td></tr><tr class="island-rest" style="--island-rest:10"><td></td></tr></tbody></table>',
    );
    const rest = shell.querySelector(".island-rest");
    if (rest != null) {
      heights.set(rest, 320);
    }
    heights.set(target, 352);
    const before = fit.measureShell(target);
    expect(before).toMatchObject({ rest: 10, item: 32 });
    target.innerHTML = `<table><tbody>${"<tr><td>a</td></tr>".repeat(11)}</tbody></table>`;
    stack(target.querySelectorAll("tr"), [40]);
    heights.set(target, 440 + 12);
    if (before != null) {
      await fit.learnFit("rows", target, before);
    }
    const next = island(
      '<table><tbody><tr><td></td></tr><tr class="island-rest" style="--island-rest:10"><td></td></tr></tbody></table>',
    );
    fit.fitShell(next.shell, "rows");
    frame();
    expect(
      next.shell
        .querySelector<HTMLElement>(".island-rest")
        ?.style.getPropertyValue("--island-item"),
    ).toBe("40px");
    expect(next.shell.dataset.islandPad).toBe("20");
  });
});

describe("a row height the app sets", () => {
  it("wins over the measured one", async () => {
    const fit = await fresh();
    const { target } = island(
      "<table><tbody><tr><td>a</td></tr><tr><td>b</td></tr></tbody></table>",
    );
    stack(target.querySelectorAll("tr"), [40]);
    await fit.learnFit("rows", target, {
      height: 0,
      pad: 0,
      width: 10,
      rest: 0,
      item: 0,
    });
    authored();
    const { shell } = island(
      '<table class="authored"><tbody><tr class="island-rest" style="--island-rest:30"><td></td></tr></tbody></table>',
    );
    fit.fitShell(shell, "rows");
    frame();
    const rest = shell.querySelector<HTMLElement>(".island-rest");
    expect(rest?.style.getPropertyValue("--island-item")).toBe("");
    expect(
      rest == null
        ? ""
        : getComputedStyle(rest).getPropertyValue("--island-item"),
    ).toBe("0px");
  });
});

describe("isCurrent", () => {
  function sheet(css: string) {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
  }

  it("keeps a skeleton without scoped classes", async () => {
    const fit = await fresh();
    expect(fit.isCurrent('<div class="card"><p></p></div>')).toBe(true);
  });

  it("keeps a skeleton whose scoped styles are on the page", async () => {
    const fit = await fresh();
    sheet(".card.svelte-1abc2de { padding: 1rem }");
    sheet("@media (width > 40rem) { .row.svelte-9zz8yy { display: flex } }");
    expect(
      fit.isCurrent(
        '<div class="card svelte-1abc2de"><p class="row svelte-9zz8yy"></p></div>',
      ),
    ).toBe(true);
  });

  it("drops a skeleton whose scoped styles changed", async () => {
    const fit = await fresh();
    sheet(".card.svelte-1abc2de { padding: 1rem }");
    expect(fit.isCurrent('<div class="card svelte-0ld0ne"></div>')).toBe(false);
  });

  it("sees styles that load later", async () => {
    const fit = await fresh();
    expect(fit.isCurrent('<div class="svelte-1ate1y"></div>')).toBe(false);
    sheet(".svelte-1ate1y { color: red }");
    expect(fit.isCurrent('<div class="svelte-1ate1y"></div>')).toBe(true);
  });

  it("sees one route's styles swapped for another's", async () => {
    const fit = await fresh();
    sheet(".a.svelte-r0utea {}");
    expect(fit.isCurrent('<div class="svelte-r0uteb"></div>')).toBe(false);
    document.head.replaceChildren();
    sheet(".b.svelte-r0uteb {}");
    expect(fit.isCurrent('<div class="svelte-r0uteb"></div>')).toBe(true);
  });
});
