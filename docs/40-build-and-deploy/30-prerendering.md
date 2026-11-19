---
title: Prerendering
description: Prerendered SvelteKit pages work with svelte-islands with no extra setup. Covers what goes into the build, how fresh islands behave on a static host, and how old pages keep working after a deploy.
---

Prerendered pages need no extra setup. When SvelteKit prerenders a page, the library writes the page's parts, its deferred HTML, and the skeleton file into the build under `_parts/`:

```ts
/// file: src/routes/products/+page.server.ts
import { part } from "svelte-islands/server";

export const prerender = true;

export async function load() {
  return { products: part("catalog.products", await getProducts()) };
}
```

`adapter-static` and other static hosts serve those files like any others. (These docs are built this way, if you want to see it working.)

The plugin's handle runs during the build too, so it writes these files. It also reads `paths.base` from your config, so the parts go under the base path without any setting of their own.

A static host has no server to [rebuild](10-node-servers.md#rebuilds) a missing part, which leads to two differences.

## Old pages after a deploy

A visitor who still has an old page open can only load its parts if the host still has the old files.

If that matters to you, keep the previous build's `_parts/` files in place for a while. Their names are hashes of their contents, so old and new files never collide.

## The skeleton file

The skeleton file holds the shapes learned up to the moment the crawler requested it.

A page that was crawled later still has its own skeletons in its HTML, but a client-side navigation to that page can show a plain placeholder instead of a learned skeleton.

## Fresh islands

A prerendered page can't be rendered again, so a [fresh island](../20-core-concepts/90-fresh-islands.md) on one can't use the whole-page render. What happens next depends on whether the island has a reader:

- with a [reader](../20-core-concepts/90-fresh-islands.md#readers) from `src/islands.server.ts`, the server still runs that reader for the visitor and renders only the island. This works on a prerendered page, as long as a server answers the request
- without one, the server answers the browser's request for the page's fresh islands with 502 and logs a warning, and the island keeps the value the page was built with

On a static host there is no server to ask, so the island shows the value the page was built with, for any value it has a reader for.

```ts
/// file: src/islands.server.ts
import { reader } from "svelte-islands/server";

export const cart = reader(async (event) => getCart(event.cookies));
```
