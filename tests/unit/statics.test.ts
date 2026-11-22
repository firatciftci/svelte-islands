import { compile } from "svelte/compiler";
import { describe, expect, it } from "vitest";
import { parseComponent } from "#lib/ast.js";
import { extract } from "#lib/extract.js";
import { adoptStatics, componentImports, staticFacts } from "#lib/statics.js";

const FILE = "/app/src/lib/Card.svelte";

function facts(code: string) {
  return staticFacts(parseComponent(code, FILE));
}

describe("which components are static", () => {
  it("accepts props, constants, pure functions, and plain imports", () => {
    expect(
      facts(`<script lang="ts">
  import type { Post } from "$lib/types";
  import { format } from "$lib/format";
  import Badge from "./Badge.svelte";
  import "./card.css";

  type Props = { post: Post; tags?: Array<string> };
  const { post, tags = [] }: Props = $props();
  const LABEL = "Read more";
  function initials(name: string) {
    return name.slice(0, 2);
  }
</script>

<article class:featured={post.featured}>
  <h2>{post.title}</h2>
  <p>{format(post.date)} {initials(post.author)}</p>
  {#each tags as tag (tag)}
    <Badge {tag} />
  {/each}
  {#snippet more()}<a href="/posts/{post.slug}">{LABEL}</a>{/snippet}
  {@render more()}
</article>

<style>
  article { padding: 1rem; }
</style>`)?.components,
    ).toStrictEqual(new Map([["Badge", "./Badge.svelte"]]));
  });

  it("accepts a component with no script", () => {
    expect(facts("<footer>Made with care</footer>")).toStrictEqual({
      components: new Map(),
    });
  });

  it.each([
    ["state", "let count = $state(0);"],
    ["derived", "const { a } = $props(); const b = $derived(a * 2);"],
    ["effects", "$effect(() => {});"],
    ["a let", "let label = 'x';"],
    ["a top-level call", "console.log('hi');"],
    ["context", 'import { getContext } from "svelte";'],
    ["page state", 'import { page } from "$app/state";'],
    ["shared state", 'import { cart } from "$lib/cart.svelte";'],
    ["a class", "class Thing {}"],
    ["an id", "const id = $props.id();"],
    ["legacy props", "export let title;"],
    [
      "a named import from a component",
      'import { thing } from "./Other.svelte";',
    ],
  ])("rejects a script with %s", (_, script) => {
    expect(facts(`<script lang="ts">${script}</script>\n<p>hi</p>`)).toBeNull();
  });

  it.each([
    ["an event handler", "<button onclick={() => {}}>go</button>"],
    ["a binding", "<input bind:value={name} />"],
    ["an action", "<div use:thing></div>"],
    ["an attachment", "<div {@attach thing}></div>"],
    ["a transition", "<div transition:fade></div>"],
    ["{@html}", "{@html text}"],
    ["{#await}", "{#await promise}{/await}"],
    ["a store", "<p>{$count}</p>"],
    ["children", "{@render children?.()}"],
    ["<svelte:head>", "<svelte:head><title>x</title></svelte:head>"],
    ["<svelte:window>", "<svelte:window />"],
    ["a component it doesn't import", "<Other />"],
    ["a component with a directive", "<Badge on:click={go} />"],
    ["a spread onto an element", "<button {...props}>go</button>"],
  ])("rejects markup with %s", (_, markup) => {
    expect(
      facts(
        `<script lang="ts">import Badge from "./Badge.svelte"; const props = $props();</script>\n${markup}`,
      ),
    ).toBeNull();
  });

  it("rejects <svelte:options> and markup it can't parse", () => {
    expect(facts("<svelte:options runes />\n<p>hi</p>")).toBeNull();
    expect(facts("<p>{</p>")).toBeNull();
  });
});

describe("the imports a file renders", () => {
  it("lists default imports from .svelte files", () => {
    expect(
      componentImports(
        parseComponent(
          `<script lang="ts">
  import Card from "./Card.svelte";
  import type Thing from "./Thing.svelte";
  import { helper } from "./helper";
</script>`,
          "/app/src/routes/+page.svelte",
        ),
      ),
    ).toStrictEqual(new Map([["Card", "./Card.svelte"]]));
  });
});

const PAGE = "/app/src/routes/+page.svelte";
const SITES = new Map([
  ["Card", { source: "$lib/Card.svelte", key: "card012345" }],
]);

function adopted(code: string, target: "client" | "server") {
  const made = adoptStatics({
    code,
    filename: PAGE,
    root: parseComponent(code, PAGE),
    target,
    statics: SITES,
    host: "virtual:svelte-islands/static",
  });
  if (made != null) {
    compile(made.code, { filename: PAGE, generate: target });
  }
  return made?.code ?? null;
}

describe("adopting static components", () => {
  const code = `<script lang="ts">
  import Card from "$lib/Card.svelte";

  const { data } = $props();
</script>

{#each data.posts as post (post.slug)}
  <Card {post} featured title="Post: {post.title}" {...data.extra} />
{/each}`;

  it("renders each use through the host, with the component on the server", () => {
    const server = adopted(code, "server") ?? "";
    expect(server).toContain(
      '<IslandsStatic id="card012345" props={() => ({ "post": (post), "featured": true, "title": "Post: " + String((post.title) ?? ""), ...(data.extra) })} component={Card} />',
    );
    expect(server).toContain('import Card from "$lib/Card.svelte";');
    expect(server).toContain(
      'import IslandsStatic, { preload as islandsPreload } from "virtual:svelte-islands/static";',
    );
    expect(server).not.toContain("islandsPreload(");
  });

  it("loads the component from its own chunk in the browser, and drops the import", () => {
    const client = adopted(code, "client") ?? "";
    expect(client).toContain(`load={() => import("$lib/Card.svelte")}`);
    expect(client).not.toContain('import Card from "$lib/Card.svelte";');
    expect(client).toContain(
      'islandsPreload("card012345", () => import("$lib/Card.svelte"));',
    );
  });

  it("keeps the import when the page uses the component some other way", () => {
    const client =
      adopted(
        `<script lang="ts">
  import Card from "$lib/Card.svelte";
  const Picked = Card;
</script>

<Card />
<Picked />`,
        "client",
      ) ?? "";
    expect(client).toContain('import Card from "$lib/Card.svelte";');
  });

  it("leaves uses with directives, children, or inside an island alone", () => {
    expect(
      adopted(
        `<script lang="ts">
  import { Island } from "svelte-islands";
  import Card from "$lib/Card.svelte";
  let card = $state();
  const { data } = $props();
</script>

<Card bind:this={card} />
<Card>text</Card>
<Island part={data.posts}>
  {#snippet children(posts)}
    <Card title={posts.length} />
  {/snippet}
</Island>`,
        "client",
      ),
    ).toBeNull();
  });

  it("does nothing without static components", () => {
    expect(
      adoptStatics({
        code,
        filename: PAGE,
        root: parseComponent(code, PAGE),
        target: "client",
        statics: new Map(),
        host: "x",
      }),
    ).toBeNull();
  });
});

describe("island inference with static components", () => {
  it("lets an island that renders only static components never hydrate", () => {
    const code = `<script lang="ts">
  import { Island } from "svelte-islands";
  import Card from "$lib/Card.svelte";
  const { data } = $props();
</script>

<Island part={data.posts}>
  {#snippet children(posts)}
    {#each posts as post (post.slug)}<Card {post} />{/each}
  {/snippet}
</Island>`;
    const name = "src/routes/+page.svelte";
    const plain = extract({ code, filename: PAGE, name, target: "client" });
    const inferred = extract({
      code,
      filename: PAGE,
      name,
      target: "client",
      statics: new Set(["Card"]),
    });
    expect(plain?.inferred).toStrictEqual([]);
    expect(inferred?.inferred).toStrictEqual([`${name}:7`]);
  });
});
