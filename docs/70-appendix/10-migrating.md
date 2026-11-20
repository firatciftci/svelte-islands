---
title: Migrating
description: Upgrade a 1.x app to 2.0, or move an existing SvelteKit page to islands one value at a time.
---

## From 1.x to 2.0

Version 2.0 moves the setup into the Vite plugin, so most of the upgrade is deleting code. Run the migration first, then read the rest of this section for what it can't do and what to check.

### Run the migration

Run the migration command in your app's directory:

```sh
npx svelte-islands migrate
```

Run it on a clean working tree, and review the diff. It's safe to run again: on an app that's already on 2.0, it changes nothing. The [CLI page](../50-tooling/05-init-and-inspect.md#migrate) lists each line it prints.

### What it changes

- the settings passed to `handle()` in `src/hooks.server.ts` move to `islands()` in your Vite config, and its `store`, `prepare`, and `vary` move to exports of `src/islands.server.ts`, which the plugin reads
- the hooks files that only installed the library are deleted, and `sequence(islands(), app)` becomes your own handle
- the transport in `src/hooks.ts` is removed, and the plugin merges the app's own transport, if it has one, with the library's
- the `svelte-islands/styles.css` import is removed, because the plugin adds the stylesheet
- `learn`, `load`, `loadNow`, `peek`, `replay`, `whenWanted`, `unroll`, and the `Want` type move to `svelte-islands/advanced`

### What it can't do

When a hooks file does something the command can't follow, it leaves that file alone, prints a `note:` line that says why, and sets `islands({ hooks: false })`. The reasons include a `handle()` that's called more than once or passed around, options that aren't object literals or constants, and a handle that isn't first in `sequence()`. In that case, the migration renames the imports to `islandsHandle` and `islandsTransport` in the file, so the code keeps working once you finish it by hand.

If `src/islands.server.ts` already exists, the migration doesn't overwrite it. It prints the exports to add, and it exits with 1.

### Writing the hooks yourself

With `hooks: false`, the plugin doesn't install the handle or the transport, so you write them. Export the handle from `src/hooks.server.ts`, with `islandsHandle` first in `sequence()`:

```ts
/// file: src/hooks.server.ts
import { sequence } from "@sveltejs/kit/hooks";
import { islandsHandle } from "svelte-islands/server";
import { store } from "./islands.server";

export const handle = sequence(
  islandsHandle({
    store,
    // the settings you moved out of islands() in vite.config.ts
  }),
  app,
);
```

Here `app` stands for your own handle, as before. Export the transport from `src/hooks.ts`. If your app has codecs of its own, pass them as the `codecs` option, which defaults to none.

```ts
/// file: src/hooks.ts
import { islandsTransport } from "svelte-islands";

export const transport = islandsTransport();
```

### Advanced imports

`learn`, `load`, `loadNow`, `peek`, `replay`, `whenWanted`, `unroll`, and the `Want` type now come from `svelte-islands/advanced`. The migration rewrites your imports, but if you import these in your own code, change the path yourself. `Island` and the other main exports stay where they were.

### Shell pages run their script

On a page with `csr = false`, the page's instance `<script>` now runs once in the browser. Islands on the page share its live state and can call its functions. In 1.x, each island got a serialized copy of the values it read, and functions couldn't cross.

That's a change to check. Side effects in the script, such as timers, fetches, and listeners, now run in the browser. To keep the 1.x behavior for a page, export `islandsScript` as `false` from its module script:

```svelte
<!--- file: src/routes/shell/+page.svelte --->
<script module>
  export const islandsScript = false;
</script>
```

The page also falls back to the 1.x behavior when its script uses `bind:this`, imports `$app/navigation`, `$app/forms`, or `$app/server`, a private `$env` module, or a server-only module, imports a package that the plugin doesn't know runs in the browser, or uses `await` outside a function. To run the script anyway, list a package like that in `islands({ shell: { allow } })`. The page falls back when its data can't be serialized, too, and then logs [`islands_shell_script`](../70-appendix/25-errors.md#islands_shell_script). The `svelte-islands/eslint` rule flags imports from navigation and forms on these pages.

### Static components

Static components are on by default. A component that can never change keeps its server HTML without hydrating, and its code stays out of the first load. [Static components](../20-core-concepts/95-static-components.md) explains what counts as static. To turn the behavior off for the whole app, set `staticComponents: false` in `islands()`:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit(), islands({ staticComponents: false })],
});
```

### The render values

`render` takes five values: `"server"`, `"deferred"`, `"client"`, `"fresh"`, and `"streamed"`. `"fresh"` gives each visitor their own HTML on a page you cache, and [`"streamed"`](../20-core-concepts/20-islands.md#streamed) is for an island whose data arrives after the rest of the page. The plugin is required in 2.0. An app without it fails with [`islands_no_plugin`](../70-appendix/25-errors.md#islands_no_plugin), so add the plugin before anything else.

## Moving a page to islands

You can move an existing page one value at a time. Your app keeps working after each step, so you can stop whenever you like and ship what you have.

### Measure the page

You'll want to know what moved, so start by writing down where your page stands. Add a budget file to your project...

```json
/// file: islands.budget.json
{
  "limits": { "raw": 400, "gzip": 60, "inline": 150 },
  "pages": { "/products": {} }
}
```

...and run [the check](../50-tooling/10-budget-check.md) against a running copy of your app:

```sh
npx svelte-islands check http://localhost:4173
```

### Add the library

Follow [setup](../10-getting-started/20-setup.md). Nothing on your page changes until you make a part.

### Find the heavy values

Look at what your `load` functions return for the page. One or two values usually account for most of the serialized data (a long list of products, a set of map shapes, a chart's series), so start with the largest one.

### Wrap the value in `part`

Give the value a name. The library stores the skeleton under this name, so you should [keep it stable](../20-core-concepts/10-parts.md#names):

```ts
/// file: src/routes/products/+page.server.ts
import { part } from "svelte-islands/server";

export async function load() {
  return { products: part("catalog.products", await getProducts()) };
}
```

### Render it in an island

Replace the place that reads the value with an `Island`:

```svelte
<!--- file: src/routes/products/+page.svelte --->
<script>
  import { Island } from "svelte-islands";

  let { data } = $props();
</script>

<Island part={data.products}>
  {#snippet children(products)}
    <ProductTable {products} />
  {/snippet}
</Island>
```

`data.products` is now a `Part` and not an array, so `svelte-check` will flag every other place that read it. You can fix each one in one of three ways:

- if another component needs the same products, render it in the same island, or give it [its own island](../20-core-concepts/50-reading-parts.md#views) with the same part and a `view`
- if it needs a total or a count, compute that on the server and return it from `load` as its own small value
- if a script needs the value, use [`peek` or `load`](../20-core-concepts/50-reading-parts.md)

### Pick when it loads

The default suits most content, and [choosing a mode](../20-core-concepts/20-islands.md#choosing-a-mode) lists the others.

A value of 4,096 characters or less [stays in your page](../20-core-concepts/10-parts.md#small-parts-stay-in-the-page), so an island around it costs almost nothing. It also is not a hydration boundary unless you set `render="deferred"`, so a small part will not delay its hydration.

### Keep per-visitor data out of public URLs

Parts are served from public, immutable URLs, so anything that differs per visitor needs [`private: true`](../60-best-practices/10-private-data.md). You can turn on the [ESLint rules](../50-tooling/20-eslint.md) to catch this as you write:

```js
/// file: eslint.config.js
import islands from "svelte-islands/eslint";

export default [islands.configs.recommended];
```

### Share parts between servers

If you run more than one process, or your hosting restarts processes often, export a `store` from `src/islands.server.ts`. Without one, a process that does not have a part reruns the page that made it.

### Split each island's code

The Vite plugin gives each island its own chunk, so the page loads the code outside islands, and each island loads its own. The plugin is required in 2.0, and `init` adds it next to `sveltekit()`:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit(), islands()] });
```

Pages with `csr = false` keep their islands too, which [the Vite plugin](../20-core-concepts/70-vite-plugin.md) explains.

### Keep it from growing back

Add `svelte-islands check` to CI, and render the [overlay](../50-tooling/30-overlay.md) in development:

```svelte
<!--- file: src/routes/+layout.svelte --->
<script>
  import { dev } from "$app/env";
  import Devtools from "svelte-islands/devtools";
</script>

{#if dev}
  <Devtools />
{/if}
```

### What behaves differently

- an island's server HTML renders synchronously, so its children can't use `await`: load the data into the part instead ([more on async mode](50-async-mode.md))
- a deferred island's HTML is not in the page yet, so a link to an id inside it finds nothing unless that id is on a heading. Put the id on an element outside the island
- an island's wrapper is a `div`, which the browser moves out of a table, so inside a table you should use [`as="tbody"`](../30-long-content/20-long-tables.md)
- a deferred island's content is not in the first response, so a test that looks for it in the page's HTML will have to use a browser

## Upgrading from 0.8

Version 1.0 renames the `Island` props. Each rename is a change to one prop, and `svelte-check` flags any old prop you miss:

- `defer` is now `render="deferred"`
- `defer="idle"`, the strategy form, is now `render="deferred" reveal="idle"`, and `defer when="visible"` is now `render="deferred" hydrate="visible"`
- `ssr={false}` is now `render="client"`
- `when` is now `hydrate`, which also takes an array, where the first strategy to fire wins

`render="fresh"` and `prefetch` are new, and the Vite plugin was optional in 1.0. In 2.0 it's required. The `when` field in `observe` events keeps its name, because it names the strategy that woke the island.
