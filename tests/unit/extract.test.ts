import { compile } from "svelte/compiler";
import { describe, expect, it } from "vitest";
import { extract } from "#lib/extract.js";

const FILE = "/app/src/routes/+page.svelte";

function page(script: string, markup: string, style = "") {
  return `<script lang="ts">
  import { Island } from "svelte-islands";
${script}
</script>

${markup}
${style}`;
}

function client(code: string) {
  const extracted = extract({
    code,
    filename: FILE,
    name: "src/routes/+page.svelte",
    target: "client",
  });
  if (extracted == null) {
    throw new Error("expected islands");
  }
  for (const made of [
    { source: extracted.code, file: FILE },
    ...extracted.modules,
  ]) {
    compile(made.source, { filename: made.file, generate: "client" });
    compile(made.source, { filename: made.file, generate: "server" });
  }
  return extracted;
}

function only(code: string) {
  const extracted = client(code);
  expect(extracted.warnings).toStrictEqual([]);
  expect(extracted.modules).toHaveLength(1);
  const [made] = extracted.modules;
  if (made == null) {
    throw new Error("expected a module");
  }
  return { page: extracted.code, module: made.source };
}

describe("extract", () => {
  it("leaves a component without islands alone", () => {
    expect(
      extract({
        code: "<p>hello</p>",
        filename: FILE,
        name: "src/routes/+page.svelte",
        target: "client",
      }),
    ).toBeNull();
    expect(
      extract({
        code: `<script>import { Pending } from "svelte-islands";</script>`,
        filename: FILE,
        name: "src/routes/+page.svelte",
        target: "client",
      }),
    ).toBeNull();
  });

  it("moves the snippet and its imports out of the page", () => {
    const { page: rewritten, module } = only(
      page(
        `  import Rows from "$lib/Rows.svelte";
  const { data } = $props();`,
        `<Island part={data.rows}>
  {#snippet children(rows)}
    <Rows {rows} />
  {/snippet}
</Island>`,
      ),
    );
    expect(rewritten).not.toContain("Rows");
    expect(rewritten).toMatch(
      /code=\{\(\) => import\("\/app\/src\/routes\/__island-[\w-]{10}-\+page\.svelte"\)\}/u,
    );
    expect(rewritten).toMatch(/module="[\w-]{12}"/u);
    expect(rewritten).not.toContain("scope=");
    expect(module).toContain(`import Rows from "$lib/Rows.svelte";`);
    expect(module).toContain("{#snippet body(rows, scope)}");
    expect(module).toContain("export { body };");
    expect(module).toContain('<script module lang="ts">');
  });

  it("keeps an import the page still uses", () => {
    const { page: rewritten } = only(
      page(
        `  import Rows from "$lib/Rows.svelte";
  const { data } = $props();`,
        `<Rows rows={[]} />
<Island part={data.rows}>
  {#snippet children(rows)}<Rows {rows} />{/snippet}
</Island>`,
      ),
    );
    expect(rewritten).toContain(`import Rows from "$lib/Rows.svelte";`);
  });

  it("keeps the rest of a partly used import", () => {
    const { page: rewritten, module } = only(
      page(
        `  import { format, parse as read } from "$lib/text";
  const { data } = $props();`,
        `<p>{read("x")}</p>
<Island part={data.rows}>
  {#snippet children(rows)}<p>{format(rows)}</p>{/snippet}
</Island>`,
      ),
    );
    expect(rewritten).toContain(`import { parse as read } from "$lib/text"`);
    expect(module).toContain(`import { format } from "$lib/text";`);
  });

  it("reads page values through getters and writes through setters", () => {
    const { page: rewritten, module } = only(
      page(
        `  const { data } = $props();
  let count = $state(0);
  const label = $derived(count + "!");`,
        `<Island part={data.rows}>
  {#snippet children(rows)}
    <button onclick={() => (count += rows.length)}>{label}</button>
  {/snippet}
</Island>`,
      ),
    );
    expect(rewritten).toContain("get count() { return count; }");
    expect(rewritten).toMatch(/set count\((\w+)\) \{ count = \1; \}/u);
    expect(rewritten).toContain("get label() { return label; }");
    expect(rewritten).not.toContain("set label");
    expect(module).toContain("scope.count += rows.length");
    expect(module).toContain("{scope.label}");
  });

  it("rewrites shorthand attributes, bindings, and directives", () => {
    const { module, page: rewritten } = only(
      page(
        `  const { data } = $props();
  let value = $state("");
  let open = $state(false);
  let color = $state("red");
  let title = $state("t");
  function tooltip(node: HTMLElement) {}`,
        `<Island part={data.rows}>
  {#snippet children(rows)}
    <input bind:value {title} />
    <details bind:open class:open style:color use:tooltip></details>
  {/snippet}
</Island>`,
      ),
    );
    expect(module).toContain("bind:value={scope.value}");
    expect(module).toContain("title={scope.title}");
    expect(module).toContain("bind:open={scope.open}");
    expect(module).toContain("class:open={scope.open}");
    expect(module).toContain("style:color={scope.color}");
    expect(module).toContain("use:scope.tooltip");
    expect(rewritten).toMatch(/set value\(/u);
    expect(rewritten).toMatch(/set open\(/u);
    expect(rewritten).not.toMatch(/set color\(/u);
  });

  it("expands shorthand properties", () => {
    const { module } = only(
      page(
        `  const { data } = $props();
  const unit = "kg";`,
        `<Island part={data.rows}>
  {#snippet children(rows)}<p>{JSON.stringify({ unit, rows })}</p>{/snippet}
</Island>`,
      ),
    );
    expect(module).toContain("{ unit: scope.unit, rows }");
  });

  it("leaves names declared inside the snippet alone", () => {
    const { page: rewritten, module } = only(
      page(
        `  const { data } = $props();
  let item = $state(0);
  let index = $state(0);
  let total = $state(0);
  let value = $state(0);
  let found = $state(0);`,
        `<Island part={data.rows}>
  {#snippet children(rows)}
    {#each rows as item, index (item.id)}<p>{item.name} {index}</p>{/each}
    {const total = rows.length}
    {@const value = total * 2}
    {#await Promise.resolve(1) then found}{found}{/await}
    {#snippet inner(item: number)}{item}{/snippet}
    {@render inner(value)}
    <p>{[1].map((total) => total + 1)}</p>
    <p>{(() => { const found = 1; return found; })()}</p>
  {/snippet}
</Island>`,
      ),
    );
    expect(rewritten).not.toContain("scope=");
    expect(module).not.toContain("scope.");
  });

  it("captures each-block values around the island", () => {
    const { page: rewritten, module } = only(
      page(
        `  const { data } = $props();
  const groups = ["a", "b"];`,
        `{#each groups as group, index (group)}
  <Island part={data.rows} view={group}>
    {#snippet children(rows)}<p>{group} {index}</p>{/snippet}
  </Island>
{/each}`,
      ),
    );
    expect(rewritten).toContain("get group() { return group; }");
    expect(rewritten).toContain("get index() { return index; }");
    expect(module).toContain("{scope.group} {scope.index}");
  });

  it("passes components that aren't imports through the scope", () => {
    const { module } = only(
      page(
        `  import A from "$lib/A.svelte";
  import B from "$lib/B.svelte";
  const { data, wide } = $props();
  const View = $derived(wide ? A : B);`,
        `<Island part={data.rows}>
  {#snippet children(rows)}<View {rows}>text</View>{/snippet}
</Island>`,
      ),
    );
    expect(module).toContain("<scope.View {rows}>text</scope.View>");
  });

  it("reads and writes stores through the scope", () => {
    const { page: rewritten, module } = only(
      page(
        `  import { writable } from "svelte/store";
  const { data } = $props();
  const count = writable(0);`,
        `<Island part={data.rows}>
  {#snippet children(rows)}<button onclick={() => ($count += 1)}>{$count}</button>{/snippet}
</Island>`,
      ),
    );
    expect(rewritten).toContain("get $count() { return $count; }");
    expect(rewritten).toMatch(/set \$count\(/u);
    expect(module).toContain("scope.$count += 1");
  });

  it("copies the page's snippets that the island renders", () => {
    const { page: rewritten, module } = only(
      page(
        `  import Badge from "$lib/Badge.svelte";
  const { data } = $props();
  let tone = $state("calm");`,
        `{#snippet badge(label: string)}<Badge {label} {tone} />{/snippet}
<Island part={data.rows}>
  {#snippet children(rows)}{@render badge(rows[0])}{/snippet}
</Island>`,
      ),
    );
    expect(rewritten).not.toContain("{#snippet badge");
    expect(rewritten).not.toContain("Badge");
    expect(module).toContain("{#snippet badge(label: string)}");
    expect(module).toContain("tone={scope.tone}");
    expect(module).toContain(`import Badge from "$lib/Badge.svelte";`);
  });

  it("shares one module between islands that pass the same snippet", () => {
    const extracted = client(
      page(
        `  import Table from "$lib/Table.svelte";
  const { data } = $props();`,
        `{#snippet table(rows)}<Table {rows} />{/snippet}
<Island part={data.a} children={table} />
<Island part={data.b} children={table} />`,
      ),
    );
    const [first, second] = extracted.modules;
    expect(first?.file).toBe(second?.file);
    expect(first?.id).not.toBe(second?.id);
    expect(extracted.code).not.toContain("{#snippet table");
    expect(extracted.code).not.toContain("Table");
  });

  it("follows a renamed import", () => {
    const extracted = client(`<script>
  import { Island as Isle } from "svelte-islands";
  import Rows from "$lib/Rows.svelte";
  const { data } = $props();
</script>

<Isle part={data.rows}>{#snippet children(rows)}<Rows {rows} />{/snippet}</Isle>`);
    expect(extracted.modules).toHaveLength(1);
  });

  it("ignores type annotations and assertions", () => {
    const { page: rewritten, module } = only(
      page(
        `  import type { Row } from "$lib/types";
  import { Kind } from "$lib/kind";
  const { data } = $props();
  type Local = { id: number };`,
        `<Island part={data.rows}>
  {#snippet children(rows: Array<Row>)}<p>{(rows[0] as Local).id} {rows.length satisfies number} {Kind.A}</p>{/snippet}
</Island>`,
      ),
    );
    expect(rewritten).not.toContain("scope=");
    expect(module).toContain(`import { Kind } from "$lib/kind";`);
    expect(module).not.toContain("Row }");
  });

  it("marks islands for the server without moving anything", () => {
    const code = page(
      `  import Rows from "$lib/Rows.svelte";
  const { data } = $props();
  let count = $state(0);`,
      `<Island part={data.rows}>
  {#snippet children(rows)}<Rows {rows} onpick={() => count++} />{/snippet}
</Island>`,
    );
    const server = extract({
      code,
      filename: FILE,
      name: "src/routes/+page.svelte",
      target: "server",
    });
    const browser = extract({
      code,
      filename: FILE,
      name: "src/routes/+page.svelte",
      target: "client",
    });
    expect(server?.code).toContain("{#snippet children(rows)}");
    expect(server?.code).toContain(`import Rows from "$lib/Rows.svelte";`);
    expect(server?.code).toContain("get count() { return count; }");
    expect(server?.code).not.toContain("set count");
    expect(server?.code).not.toContain("code=");
    expect(server?.modules[0]?.id).toBe(browser?.modules[0]?.id);
    compile(server?.code ?? "", { filename: FILE, generate: "server" });
  });

  it.each([
    [
      "scoped styles",
      `<Island part={data.rows}>{#snippet children(rows)}<p class="a">{rows}</p>{/snippet}</Island>`,
      "<style>.a { color: red; }</style>",
      "scoped styles",
    ],
    [
      "svelte:self",
      `<Island part={data.rows}>{#snippet children(rows)}<svelte:self />{/snippet}</Island>`,
      "",
      "<svelte:self>",
    ],
    [
      "$$props",
      `<Island part={data.rows}>{#snippet children(rows)}{$$props.x}{/snippet}</Island>`,
      "",
      "$$props",
    ],
    [
      "a debug tag",
      `<Island part={data.rows}>{#snippet children(rows)}{@debug data}{/snippet}</Island>`,
      "",
      "{@debug data}",
    ],
    [
      "a name that means something else where the island is",
      `{#snippet show()}{item}{/snippet}
{#each [1] as item}<Island part={data.rows}>{#snippet children(rows)}{@render show()}{/snippet}</Island>{/each}`,
      "",
      `"item" means something else`,
    ],
    [
      "children that aren't a snippet",
      `<Island part={data.rows} children={pick()} />`,
      "",
      "aren't a snippet",
    ],
  ])("leaves an island in the page for %s", (_, markup, style, reason) => {
    const extracted = extract({
      code: page(
        `  const { data } = $props();
  const item = 1;
  function pick() {}`,
        markup,
        style,
      ),
      filename: FILE,
      name: "src/routes/+page.svelte",
      target: "client",
    });
    expect(extracted?.modules).toStrictEqual([]);
    expect(extracted?.warnings.join("\n")).toContain(reason);
  });

  it.each([
    ["a class it uses", `<p class="a">`, ".a { color: red; }"],
    ["its tag", `<p>`, "section p { color: red; }"],
    ["a selector inside :has()", `<p>`, ".x:has(p) { color: red; }"],
    [
      "a class it may get at runtime",
      `<p class={rows.length > 1 ? "a" : "b"}>`,
      ".a { color: red; }",
    ],
    ["a spread", `<p {...data}>`, ".a { color: red; }"],
    ["an attribute it has", `<p data-on="1">`, "[data-on] { color: red; }"],
    [
      "a class directive",
      `<p class:a={rows.length > 1}>`,
      ".a { color: red; }",
    ],
    [
      "a nested rule",
      `<p class="b">`,
      "@media (width > 1px) { .a { .b { color: red; } } }",
    ],
    ["a dynamic element", `<svelte:element this="p">`, "p { color: red; }"],
  ])(
    "leaves an island in the page when its markup matches %s",
    (_, open, style) => {
      const tag = open.startsWith("<svelte:element") ? "svelte:element" : "p";
      const extracted = extract({
        code: page(
          `  const { data } = $props();`,
          `<Island part={data.rows}>{#snippet children(rows)}${open}{rows}</${tag}>{/snippet}</Island>`,
          `<style>${style}</style>`,
        ),
        filename: FILE,
        name: "src/routes/+page.svelte",
        target: "client",
      });
      expect(extracted?.modules).toStrictEqual([]);
      expect(extracted?.warnings.join("\n")).toContain("scoped styles");
    },
  );

  it.each([
    ["another class", `<p class="b">{rows}</p>`, ".a { color: red; }"],
    ["another tag", `<p>{rows}</p>`, "section span { color: red; }"],
    ["the root", `<p>{rows}</p>`, ":root { --gap: 1rem; }"],
    [
      "a global block",
      `<p class="a">{rows}</p>`,
      ".page :global { .a { color: red; } }",
    ],
    [
      "a global inside a compound selector",
      `<p class="b">{rows}</p>`,
      ":global(.b) span { color: red; }",
    ],
    ["a component", `<Rows {rows} />`, ".a { color: red; } p { color: blue; }"],
  ])("splits islands whose markup meets only %s", (_, markup, style) => {
    only(
      page(
        `  import Rows from "$lib/Rows.svelte";
  const { data } = $props();`,
        `<Island part={data.rows}>{#snippet children(rows)}${markup}{/snippet}</Island>`,
        `<style>${style}</style>`,
      ),
    );
  });

  it("splits islands whose markup only meets global styles", () => {
    only(
      page(
        `  const { data } = $props();`,
        `<Island part={data.rows}>{#snippet children(rows)}<p class="a">{rows}</p>{/snippet}</Island>`,
        "<style>:global(.a) { color: red; } @keyframes spin { from { opacity: 0; } }</style>",
      ),
    );
  });

  it("gives every island a stable id", () => {
    const code = page(
      `  const { data } = $props();`,
      `<Island part={data.a}>{#snippet children(a)}{a}{/snippet}</Island>
<Island part={data.b}>{#snippet children(b)}{b}{/snippet}</Island>`,
    );
    const first = extract({
      code,
      filename: FILE,
      name: "src/routes/+page.svelte",
      target: "client",
    });
    const again = extract({
      code,
      filename: FILE,
      name: "src/routes/+page.svelte",
      target: "client",
    });
    expect(first?.modules.map((made) => made.id)).toStrictEqual(
      again?.modules.map((made) => made.id),
    );
    expect(new Set(first?.modules.map((made) => made.id)).size).toBe(2);
  });
});

describe('inferring hydrate="never"', () => {
  function inferred(
    script: string,
    markup: string,
    attributes = "",
    target: "client" | "server" = "client",
  ) {
    const extracted = extract({
      code: page(
        `  const { data } = $props();\n${script}`,
        `<Island part={data.rows}${attributes}>{#snippet children(rows)}${markup}{/snippet}</Island>`,
      ),
      filename: FILE,
      name: "src/routes/+page.svelte",
      target,
      isDev: true,
    });
    if (extracted?.modules.length !== 1) {
      throw new Error("expected one island");
    }
    const why = /why=\{"([^"]*)"\}/u.exec(extracted.code)?.[1] ?? null;
    return { isNever: extracted.code.includes(`hydrate="never"`), why };
  }

  it.each([
    ["text and expressions", "", "<p>{rows.length} rows</p>"],
    [
      "blocks, @const, and @html",
      "",
      "{#each rows as row (row.id)}{@const label = row.label}{#if label}<p>{@html label}</p>{:else}<hr />{/if}{/each}{#key rows}<i>key</i>{/key}",
    ],
    [
      "class and style directives",
      "",
      `<p class:wide={rows.length > 2} style:color="red">x</p>`,
    ],
    [
      "a page snippet that is static",
      "",
      "{#snippet row(r)}<li>{r}</li>{/snippet}<ul>{#each rows as r}{@render row(r)}{/each}</ul>",
    ],
    ["a constant from the script", `  const LABEL = "rows";`, "<p>{LABEL}</p>"],
    [
      "a constant object from the script",
      `  const format = new Intl.NumberFormat("en");`,
      "<p>{format.format(rows.length)}</p>",
    ],
    [
      "a function from a module",
      `  import { label } from "./label.ts";`,
      "<p>{label(rows)}</p>",
    ],
    [
      "a plain form and link",
      "",
      `<form method="post"><button>Go</button></form><a href="/x">x</a><details><summary>s</summary>d</details>`,
    ],
  ])("never hydrates %s", (_name, script, markup) => {
    expect(inferred(script, markup)).toStrictEqual({
      isNever: true,
      why: "inferred",
    });
  });

  it.each([
    [
      "state",
      `  let count = $state(0);`,
      "<p>{count}</p>",
      "it reads count, which can change",
    ],
    ["props", "", "<p>{data.title}</p>", "it reads data, which can change"],
    [
      "a let",
      `  let label = "x";`,
      "<p>{label}</p>",
      "it reads label, which can change",
    ],
    [
      "a function from the script",
      `  function label() { return "x"; }`,
      "<p>{label()}</p>",
      "it reads label, which can change",
    ],
    [
      "a constant with a getter",
      `  const box = { get value() { return 1; } };`,
      "<p>{box.value}</p>",
      "it reads box, which can change",
    ],
    [
      "a store",
      `  import { writable } from "./stores.ts";\n  const count = writable(0);`,
      "<p>{$count}</p>",
      "it reads $count, which can change",
    ],
    [
      "page state",
      `  import { page as current } from "$app/state";`,
      "<p>{current.url}</p>",
      "it uses current from $app/state",
    ],
    [
      "a state module",
      `  import { counter } from "./counter.svelte.ts";`,
      "<p>{counter.value}</p>",
      "it uses counter from ./counter.svelte.ts",
    ],
    ["the time", "", "<p>{Date.now()}</p>", "it reads Date"],
    ["randomness", "", "<p>{Math.random()}</p>", "it reads Math"],
    [
      "a click handler",
      "",
      `<button onclick={() => {}}>x</button>`,
      "it has an onclick handler",
    ],
    [
      "a binding",
      "",
      `<input bind:value={rows.length} />`,
      "it uses a binding",
    ],
    [
      "an action",
      `  import { tip } from "./tip.ts";`,
      `<p use:tip>x</p>`,
      "it uses an action",
    ],
    [
      "an attachment",
      `  import { tip } from "./tip.ts";`,
      `<p {@attach tip}>x</p>`,
      "it uses an attachment",
    ],
    [
      "a transition",
      `  import { fade } from "./fade.ts";`,
      `<p transition:fade>x</p>`,
      "it uses a transition",
    ],
    [
      "an await block",
      "",
      `{#await Promise.resolve(rows) then done}<p>{done}</p>{/await}`,
      "it uses {#await}",
    ],
    [
      "a component",
      `  import Row from "./row.svelte";`,
      `<Row {rows} />`,
      "it uses Row from ./row.svelte",
    ],
    [
      "a boundary",
      "",
      `<svelte:boundary><p>x</p></svelte:boundary>`,
      "it uses <svelte:boundary>",
    ],
    [
      "a changing element",
      "",
      `<svelte:element this={rows.tag}>x</svelte:element>`,
      "it uses <svelte:element> with a this that can change",
    ],
  ])("hydrates when it reads or uses %s", (_name, script, markup, why) => {
    expect(inferred(script, markup)).toStrictEqual({ isNever: false, why });
  });

  it("leaves an island alone when it sets its own hydration or rendering", () => {
    expect(inferred("", "<p>x</p>", ` hydrate="visible"`)).toStrictEqual({
      isNever: false,
      why: null,
    });
    expect(inferred("", "<p>x</p>", ` render="deferred"`)).toStrictEqual({
      isNever: false,
      why: null,
    });
    expect(inferred("", "<p>x</p>", ` {...{}}`)).toStrictEqual({
      isNever: false,
      why: null,
    });
    expect(inferred("", "<p>x</p>", ` render="server"`)).toStrictEqual({
      isNever: true,
      why: "inferred",
    });
    expect(inferred("", "<p>x</p>", ` render="streamed"`)).toStrictEqual({
      isNever: true,
      why: "inferred",
    });
  });

  it("marks the server output the same way", () => {
    expect(inferred("", "<p>x</p>", "", "server")).toStrictEqual({
      isNever: true,
      why: "inferred",
    });
  });

  it("explains nothing outside dev", () => {
    const extracted = extract({
      code: page(
        `  const { data } = $props();`,
        `<Island part={data.rows}>{#snippet children(rows)}<p>{rows}</p>{/snippet}</Island>`,
      ),
      filename: FILE,
      name: "src/routes/+page.svelte",
      target: "client",
    });
    expect(extracted?.code).toContain(`hydrate="never"`);
    expect(extracted?.code).not.toContain("why=");
  });
});

describe("the page script on a shell page", () => {
  const SCRIPT = `  import { page } from "$app/state";
  import Table from "./table.svelte";

  let { data } = $props();
  let count = $state(0);
  const label = $derived(page.url.pathname);

  function bump() {
    count += 1;
  }`;
  const MARKUP = `<Table rows={data.rows} />
<Island part={data.rows}>
  {#snippet children(rows)}
    <button onclick={() => { bump(); count += rows.length; }}>{label} {count}</button>
  {/snippet}
</Island>`;

  function shell(
    code: string,
    target: "client" | "server" = "client",
    allowed: Array<string> = [],
  ) {
    const extracted = extract({
      code,
      filename: FILE,
      name: "src/routes/+page.svelte",
      target,
      isShellPage: true,
      allowed,
    });
    if (extracted == null) {
      throw new Error("expected islands");
    }
    return extracted;
  }

  it("runs in its own module with no markup, and exposes what islands read", () => {
    const { script, scriptSkipped } = shell(page(SCRIPT, MARKUP));
    expect(scriptSkipped).toBeNull();
    if (script == null) {
      throw new Error("expected a script module");
    }
    compile(script.source, { filename: script.file, generate: "client" });
    expect(script.file).toMatch(/__script-[\w-]{10}-\+page\.svelte$/u);
    expect(script.source).not.toContain("<Island");
    expect(script.source).not.toContain("./table.svelte");
    expect(script.source).not.toContain('from "svelte-islands"');
    expect(script.source).toContain(
      'import { page } from "svelte-islands/shell";',
    );
    expect(script.source).toContain('Symbol.for("svelte-islands:expose")');
    expect(script.source).toContain("get count() { return count; }");
    expect(script.source).toContain("set count(value) { count = value; }");
    expect(script.source).toContain("get label() { return label; }");
    expect(script.source).not.toContain("set label(");
    expect(script.source).toContain("get bump() { return bump; }");
  });

  it("tells the server which values the script serves", () => {
    const { code, script } = shell(page(SCRIPT, MARKUP), "server");
    expect(script).toMatchObject({ file: "", source: "" });
    expect(code).toContain(`script: ${JSON.stringify(script?.id)}`);
    expect(code).toMatch(/live: \["(?:bump|count|label)",/u);
  });

  it("names the same script on the server and in the browser", () => {
    expect(shell(page(SCRIPT, MARKUP), "server").script?.id).toBe(
      shell(page(SCRIPT, MARKUP)).script?.id,
    );
  });

  for (const [why, script, markup] of [
    [
      "bind:this",
      `${SCRIPT}\n  let element = $state<HTMLElement>();`,
      `${MARKUP}\n<div bind:this={element}></div>`,
    ],
    [
      "$app/navigation",
      `${SCRIPT}\n  import { goto } from "$app/navigation";\n  void goto;`,
      MARKUP,
    ],
    [
      "/server",
      `${SCRIPT}\n  import { secret } from "$lib/server/keys";\n  void secret;`,
      MARKUP,
    ],
    [
      "node:fs",
      `${SCRIPT}\n  import { readFileSync } from "node:fs";\n  void readFileSync;`,
      MARKUP,
    ],
    ["analytics", `${SCRIPT}\n  import "analytics";`, MARKUP],
    [
      "await outside a function",
      `${SCRIPT}\n  await Promise.resolve();`,
      MARKUP,
    ],
  ] as const) {
    it(`falls back to copies of the page's values when the script uses ${why}`, () => {
      const extracted = shell(page(script, markup));
      expect(extracted.script).toBeNull();
      expect(extracted.scriptSkipped).toContain(why);
      expect(shell(page(script, markup), "server").code).toContain(
        "script: null",
      );
    });
  }

  it("runs with the app's own modules, and packages the app allows", () => {
    const script = `${SCRIPT}\n  import { format } from "$lib/format";\n  import { tone } from "#lib/tone.js";\n  import { scale } from "d3-scale";\n  import { cubicOut } from "svelte/easing";\n  void [format, tone, scale, cubicOut];`;
    expect(shell(page(script, MARKUP)).scriptSkipped).toContain("d3-scale");
    expect(
      shell(page(script, MARKUP), "client", ["d3-scale"]).scriptSkipped,
    ).toBeNull();
  });

  it("runs with SvelteKit's browser-safe modules, but never private ones", () => {
    const safe = `${SCRIPT}\n  import { browser, dev } from "$app/env";\n  void [browser, dev];`;
    expect(shell(page(safe, MARKUP)).scriptSkipped).toBeNull();
    const dynamic = `${SCRIPT}\n  import { env } from "$app/env/public";\n  void env;`;
    expect(shell(page(dynamic, MARKUP)).scriptSkipped).toContain(
      "$app/env/public",
    );
    for (const source of ["$app/env/private", "$env/dynamic/private"]) {
      const secret = `${SCRIPT}\n  import { KEY } from "${source}";\n  void KEY;`;
      expect(
        shell(page(secret, MARKUP), "client", ["$app", "$env"]).scriptSkipped,
      ).toContain("only runs on the server");
    }
  });

  it("ignores packages only the markup uses, since the script leaves them out", () => {
    const script = `${SCRIPT}\n  import Chart from "chart-kit";\n  import "./page.css";`;
    const { script: module, scriptSkipped } = shell(
      page(script, `${MARKUP}\n<Chart />`),
    );
    expect(scriptSkipped).toBeNull();
    expect(module?.source).not.toContain("chart-kit");
  });

  it("falls back when the page sets islandsScript = false", () => {
    const code = `<script module>\n  export const islandsScript = false;\n</script>\n\n${page(SCRIPT, MARKUP)}`;
    expect(shell(code).scriptSkipped).toBe("it sets islandsScript = false");
  });

  it("stays out of pages that aren't shell pages, and islands that read nothing", () => {
    const extracted = client(page(SCRIPT, MARKUP));
    expect(extracted.script).toBeNull();
    expect(extracted.scriptSkipped).toBeNull();
    const quiet = shell(
      page(
        "  let { data } = $props();",
        `<Island part={data.rows}>\n  {#snippet children(rows)}\n    <p>{rows.length}</p>\n  {/snippet}\n</Island>`,
      ),
    );
    expect(quiet.script).toBeNull();
    expect(quiet.scriptSkipped).toBeNull();
  });
});
