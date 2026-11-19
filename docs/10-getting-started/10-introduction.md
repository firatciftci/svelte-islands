---
title: Introduction
description: What svelte-islands is, the problem it solves on SvelteKit pages with heavy data, and what it doesn't do for you.
---

## Before we begin

> [!NOTE]
> svelte-islands was built for [electionsarchive.com](https://electionsarchive.com), where a single page can hold tens of thousands of rows, but it works on any SvelteKit page that carries a lot of data.

If you're new to SvelteKit, we recommend starting with [its docs](https://svelte.dev/docs/kit). Everything here assumes you've written a `load` function and a component or two.

## What is svelte-islands?

svelte-islands is a library for SvelteKit pages that carry a lot of data. It keeps a big table, map, or chart out of the page's serialized data, and the browser only downloads that data when the part of the page that needs it wakes up:

```svelte
<!--- file: src/routes/products/+page.svelte --->
<script>
  import { Island } from "svelte-islands";

  let { data } = $props();
</script>

<Island part={data.products} hydrate="visible">
  {#snippet children(products)}
    <ProductTable {products} />
  {/snippet}
</Island>
```

The table still renders on the server, so its HTML is in the page from the start.

But the browser will not download `data.products`, or hydrate the table, until the table comes into view. Before that it's just HTML. Nothing runs, and there is nothing to parse.

If you've used Astro, `hydrate` will look familiar, since it does the job of a `client:*` directive.

## Why you might want it

A SvelteKit page sends your `load` data twice: once as HTML, and once as serialized data so that the page can hydrate.

For most pages that's fine, and you can stop reading here. For a page with a long table (a catalog of a few thousand products, say, or a year of orders), the serialized copy can run to several megabytes, and the browser has to parse all of it before anything responds to a click.

svelte-islands takes that copy out of the page. Each value (we call it a [_part_](../20-core-concepts/10-parts.md)) is stored under a hash of its contents at its own URL, which means browsers and CDNs can keep it forever.

[Deferred islands](../20-core-concepts/20-islands.md#deferred) do the same for HTML, so a long table below the fold costs your page a small skeleton instead of hundreds of kilobytes of markup.

While a part's data is on its way, the island shows a [skeleton](../20-core-concepts/40-skeletons.md). You do not write these by hand. The library learns them from what the island rendered last time.

## More than islands

Four extensions build on the core idea, and each has its own page. The Vite plugin, which setup adds, gives each island its own chunk of JavaScript, so the browser downloads an island's code when it downloads the island's data. With the plugin, islands also work on pages with `csr = false`, through [shell pages](../20-core-concepts/80-shell-pages.md), where the page's own script runs in the browser. A [fresh island](../20-core-concepts/90-fresh-islands.md) renders for each visitor on a page that a server can still cache. And a [static component](../20-core-concepts/95-static-components.md), one that can never change, ships as plain HTML that the browser doesn't hydrate, and its code stays out of the first load.

## What it won't do

Islands make the work happen later, and often never. They do not make it smaller.

A component with 10,000 elements takes just as long to hydrate when someone finally clicks on it, which is why there are separate tools for [long lists](../30-long-content/10-long-lists.md) and [long tables](../30-long-content/20-long-tables.md).

It also will not help a page that is already small. A part of 4,096 characters or less stays in the page, because a separate request would cost more than it saves.

[The benchmark](../70-appendix/60-benchmark.md) shows what you can expect, including where it makes little difference.
