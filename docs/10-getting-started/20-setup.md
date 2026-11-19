---
title: Setup
description: Install svelte-islands and add its Vite plugin, which sets up the handle, the transport, and the stylesheet. Then make your first island.
---

svelte-islands needs SvelteKit 3 and Svelte 5.57 or later. Install it with your package manager of choice:

```sh
npm install svelte-islands
```

Then add the plugin to your Vite config, next to `sveltekit()`:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit(), islands()] });
```

That's the whole setup. The plugin installs the server handle and the transport into SvelteKit's hooks, and it adds the stylesheet that skeletons need to your root layout. Your `src/hooks.server.ts`, `src/hooks.ts`, and `src/routes/+layout.svelte` stay as they are. If your app sets [`paths.base`](https://svelte.dev/docs/kit/configuration#paths), the plugin includes it in the URL prefix for parts.

[The Vite plugin](../20-core-concepts/70-vite-plugin.md) lists what it installs and the settings you can pass to `islands()`.

If you'd rather not edit the config by hand, `npx svelte-islands init` adds the plugin for you. It changes only what's missing, so it's safe to run again. With `--store redis` or `--store r2`, it also writes `src/islands.server.ts`, where the store goes. Parts are kept in memory until you set one, and [stores](../40-build-and-deploy/20-stores.md) covers the choices.

## Your first island

Pick the heaviest value on a page (a long list of products, for example), and wrap it in `part` in the server `load` function...

```ts
/// file: src/routes/products/+page.server.ts
import { part } from "svelte-islands/server";
import { getProducts } from "#lib/server/catalog.js";

export async function load() {
  return { products: part("catalog.products", await getProducts()) };
}
```

...then render it with `Island`, which passes the value to its snippet:

```svelte
<!--- file: src/routes/products/+page.svelte --->
<script>
  import { Island } from "svelte-islands";
  import ProductTable from "./ProductTable.svelte";

  let { data } = $props();
</script>

<Island part={data.products}>
  {#snippet children(products)}
    <ProductTable {products} />
  {/snippet}
</Island>
```

Now open the page with your browser's network panel showing. The table is in the HTML, but the products aren't in the page's data anymore. Move your pointer over the table and you'll see a request to `/_parts/`, followed by the table becoming interactive, because by default an island [wakes on the first interaction](../20-core-concepts/30-when-islands-wake.md).

There's also a request for `/_parts/skeletons.json` soon after the page loads. That's the [skeleton file](../20-core-concepts/40-skeletons.md), which holds placeholder shapes, not your data.

If you don't see a request, the value is probably small enough to [stay in the page](../20-core-concepts/10-parts.md#small-parts-stay-in-the-page).

`data.products` is a `Part` now, where it used to be an array, so `svelte-check` will flag anywhere else that read it. [Moving a page to islands](../70-appendix/10-migrating.md) walks through the ways to fix those.

Once the page is running, `npx svelte-islands inspect <url>` lists its islands, with where each one's HTML comes from and the size of its part. [Init and inspect](../50-tooling/05-init-and-inspect.md) covers both commands.

If you'd rather learn by building something, the [tutorial](30-tutorial.md) makes a product listing page one step at a time, and the [examples](../35-examples/10-comments.md) range from a comment thread to running at scale.
