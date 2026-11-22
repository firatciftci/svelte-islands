import type { Component } from "svelte";
import fc from "fast-check";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { flushSync, hydrate, mount, unmount } from "svelte";
import { compile } from "svelte/compiler";
import { render } from "svelte/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parseComponent } from "#lib/ast.js";
import { provideStatic } from "#lib/part.js";
import { adoptStatics, staticFacts } from "#lib/statics.js";

const RUNS = Number(process.env.FUZZ_RUNS ?? 40);
const ROOT = path.resolve("tests/unit/dom/.fuzz-static");
const HOST = path.resolve("src/lib/static.svelte");
const PART = path.resolve("src/lib/part.ts");
const MARKERS = /<!--(?:\[(?:!|-?\d+)?|\]|\$\w*)?-->/gu;

type Data = { title: string; count: number; items: Array<string> };
type Page = Component<{ data: Data }>;

const rendered = { statics: 0 };

function renderStatic(
  component: Component<Record<string, unknown>>,
  props: Record<string, unknown>,
) {
  rendered.statics++;
  return render(component, { props }).body.replaceAll(MARKERS, "");
}

type Draw = { int: (min: number, max: number) => number; bool: () => boolean };

function pick<T>(draw: Draw, items: ReadonlyArray<T>): T {
  return items[draw.int(0, items.length - 1)] as T;
}

function leafMarkup(draw: Draw, index: number, depth: number): string {
  const nodes: Array<() => string> = [
    () => "t",
    () => "{title}",
    () => "{twice(count)}",
    () => "{LABEL}",
    () => "<b title={title}>{count}</b>",
    () => "<i class:on={count > 1}>x</i>",
    () => "{@render tag(title)}",
  ];
  if (index > 0) {
    nodes.push(() => {
      const inner = draw.int(0, index - 1);
      return `<Leaf${inner} title={title + "!"} count={count + 1} {items} />`;
    });
  }
  if (depth > 0) {
    const deeper = () => leafMarkup(draw, index, depth - 1);
    nodes.push(
      () =>
        `{#if count > 2}<em>${deeper()}</em>{:else}<span>${deeper()}</span>{/if}`,
      () =>
        `{#each items as item, i (i)}<small data-item={item}>{item}{i}${deeper()}</small>{/each}`,
    );
  }
  return Array.from({ length: draw.int(1, 3) }, () => pick(draw, nodes)()).join(
    "",
  );
}

function leafSource(draw: Draw, index: number) {
  const imports = Array.from(
    { length: index },
    (_, inner) => `  import Leaf${inner} from "./Leaf${inner}.svelte";`,
  ).join("\n");
  return `<script>
${imports}
  const { title = "", count = 0, items = [] } = $props();
  const LABEL = "label-${index}";
  function twice(value) {
    return value * 2;
  }
</script>

{#snippet tag(value)}<u>{value}</u>{/snippet}
<span class="leaf${index}">${leafMarkup(draw, index, 2)}</span>
`;
}

function use(draw: Draw, leaves: number, item: string | null) {
  const leaf = draw.int(0, leaves - 1);
  const title = pick(draw, [
    "title={data.title}",
    'title="fixed"',
    'title="x {data.title}"',
    ...(item == null ? [] : [`title={${item}}`]),
  ]);
  const count = pick(draw, ["count={data.count}", "count={3}", ""]);
  const items = pick(draw, ["items={data.items}", ""]);
  const spread = pick(draw, ["", "{...data}"]);
  return `<Leaf${leaf} ${spread} ${title} ${count} ${items} />`;
}

function pageSource(draw: Draw, leaves: number) {
  const imports = Array.from(
    { length: leaves },
    (_, index) => `  import Leaf${index} from "./Leaf${index}.svelte";`,
  ).join("\n");
  const blocks: Array<() => string> = [
    () => `<p>{data.title}: ${use(draw, leaves, null)}</p>`,
    () =>
      `<ul>{#each data.items as item, i (i)}<li>${use(draw, leaves, "item")}</li>{/each}</ul>`,
    () =>
      `{#if data.count > 1}<section>${use(draw, leaves, null)}</section>{/if}`,
    () =>
      `<div>${use(draw, leaves, null)} and ${use(draw, leaves, null)}</div>`,
  ];
  const body = Array.from({ length: draw.int(1, 4) }, () =>
    pick(draw, blocks)(),
  ).join("\n");
  return `<script>
${imports}
  const { data } = $props();
</script>

<main>
${body}
</main>
`;
}

const datas = fc.record({
  title: fc.constantFrom("Ada", "Grace", "Lin"),
  count: fc.integer({ min: 0, max: 4 }),
  items: fc.array(fc.constantFrom("a", "b", "c"), { maxLength: 3 }),
});

const cases = fc.tuple(
  fc.gen().map((generator) => {
    const draw: Draw = {
      int: (min, max) => generator(fc.integer, { min, max }),
      bool: () => generator(fc.boolean),
    };
    const leaves = draw.int(1, 3);
    return {
      leaves: Array.from({ length: leaves }, (_, index) =>
        leafSource(draw, index),
      ),
      page: pageSource(draw, leaves),
    };
  }),
  datas,
  datas,
);

const made = { count: 0 };

function compiled(
  source: string,
  filename: string,
  target: "client" | "server",
) {
  return compile(source, { filename, generate: target, dev: true })
    .js.code.replaceAll('"./part.js"', () => JSON.stringify(PART))
    .replaceAll(
      /"(\.\/[\w-]+)\.svelte"/gu,
      (_match: string, name: string) => `"${name}.${target}.js"`,
    );
}

async function build(leaves: ReadonlyArray<string>, page: string) {
  made.count++;
  const dir = path.join(ROOT, String(made.count));
  await mkdir(dir, { recursive: true });
  const host = await readFile(HOST, "utf8");
  const sites = new Map(
    leaves.map((_, index) => [
      `Leaf${index}`,
      { source: `./Leaf${index}.svelte`, key: `leaf${index}` },
    ]),
  );
  const file = path.join(dir, "Page.svelte");
  for (const target of ["client", "server"] as const) {
    await writeFile(
      path.join(dir, `host.${target}.js`),
      compiled(host, HOST, target),
    );
    for (const [index, leaf] of leaves.entries()) {
      await writeFile(
        path.join(dir, `Leaf${index}.${target}.js`),
        compiled(leaf, path.join(dir, `Leaf${index}.svelte`), target),
      );
    }
    const adopted = adoptStatics({
      code: page,
      filename: file,
      root: parseComponent(page, file),
      target,
      statics: sites,
      host: "./host.svelte",
    })?.code;
    if (adopted == null) {
      throw new Error("expected the page to adopt its static components");
    }
    await writeFile(
      path.join(dir, `Page.${target}.js`),
      compiled(adopted, file, target),
    );
    await writeFile(
      path.join(dir, `Plain.${target}.js`),
      compiled(page, file, target),
    );
  }
  const load = async (name: string) =>
    (
      (await import(/* @vite-ignore */ path.join(dir, name))) as {
        default: Page;
      }
    ).default;
  return { load };
}

function normalized(html: string) {
  return html
    .replaceAll(/<!--.*?-->/gsu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

async function settle() {
  for (let round = 0; round < 5; round++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    flushSync();
  }
}

function fresh(component: Page, data: Data) {
  const target = document.createElement("div");
  const instance = mount(component, { target, props: { data } });
  flushSync();
  const html = normalized(target.getHTML());
  void unmount(instance);
  return html;
}

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
});

describe("static components", () => {
  it("render the same HTML adopted as they do on their own", async () => {
    await fc.assert(
      fc.asyncProperty(cases, async ([{ leaves, page }, first, next]) => {
        for (const leaf of leaves) {
          expect(
            staticFacts(parseComponent(leaf, "/app/src/lib/Leaf.svelte")),
          ).not.toBeNull();
        }
        const { load } = await build(leaves, page);
        rendered.statics = 0;
        provideStatic(renderStatic);
        const server = render(await load("Page.server.js"), {
          props: { data: first },
        }).body;
        expect(normalized(server)).toBe(
          normalized(
            render(await load("Plain.server.js"), { props: { data: first } })
              .body,
          ),
        );
        provideStatic(null);
        document.head.innerHTML = `<meta name="svelte-islands-static" content="${rendered.statics}">`;
        const built = {
          adoptedClient: await load("Page.client.js"),
          plainClient: await load("Plain.client.js"),
        };
        const target = document.createElement("div");
        target.innerHTML = server;
        document.body.replaceChildren(target);
        const props = $state({ data: first });
        const instance = hydrate(built.adoptedClient, { target, props });
        await settle();
        expect(normalized(target.getHTML())).toBe(
          fresh(built.plainClient, first),
        );
        props.data = next;
        const wanted = fresh(built.plainClient, next);
        await vi.waitFor(
          () => {
            flushSync();
            expect(normalized(target.getHTML())).toBe(wanted);
          },
          { timeout: 3000, interval: 20 },
        );
        void unmount(instance);
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});
