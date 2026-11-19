---
title: Fresh islands
description: render="fresh" keeps a cached page the same for every visitor, then fetches each island's HTML for the visitor after the page loads. Covers fresh(), readers, the request the browser makes, and what happens without a server.
---

Some content depends on who's asking, such as a greeting or the contents of a cart, and the rest of the page doesn't. If you cache the page, you can't put that content in it. A fresh island solves this: the page is the same for everyone, and the island fetches its own HTML for each visitor after the page loads.

Make the island's part with `fresh()` from `svelte-islands/server`, and set `render="fresh"` on the island:

```ts
/// file: src/routes/+page.server.ts
import { fresh } from "svelte-islands/server";

export const load = async ({ cookies }) => ({
  visitor: await fresh(
    "visitor",
    () => ({ name: cookies.get("name") ?? "guest" }),
    { name: "guest" },
  ),
});
```

```svelte
<!--- file: src/routes/+page.svelte --->
<script>
  import { Island } from "svelte-islands";

  const { data } = $props();
</script>

<Island part={data.visitor} render="fresh">
  {#snippet children(visitor)}
    <p>Hello, {visitor.name}</p>
  {/snippet}
</Island>
```

`fresh(name, read, fallback)` takes a name, like `part()`, a `read` function that reads the visitor's value, and a `fallback` for everyone else. The render never calls `read`, so no visitor's data reaches the page's HTML.

## What happens on each visit

1. The server renders the page with the `fallback` in place of each fresh island's value, and leaves a skeleton where the island's content goes. The page's HTML is the same for every visitor, so you can cache it.
2. Once the islands mount in the browser, the browser asks for the page's fresh islands with one request. The request goes to your parts prefix plus `fresh` and carries the page's path and query in `u`: `/_parts/fresh?u=/products`. An island that mounts later, such as one inside an `{#if}` block, makes a request of its own.
3. The server answers that request with the visitor's cookies. Without a [reader](#readers), it renders the whole page again. With readers, it runs only those readers and renders only those islands. Either way, it returns just the fresh islands' HTML and their parts, with `cache-control: private, no-store`, so no cache keeps the response. Every part made during that render is private, as if you'd passed `private: true`. If the server hasn't yet seen fresh islands on a page, requests for that page wait their turn behind the [rebuild limits](../40-build-and-deploy/10-node-servers.md#rebuilds), and the browser retries when the server answers 503.
4. The island puts the HTML in place, and it hydrates when its `hydrate` strategy fires, as any island does.

After a client-side navigation to the page, the island asks the same way for the new page.

Until the response arrives, the visitor sees the skeleton, and if the request fails, the island renders the fallback. So choose a fallback that's a sensible default, such as a guest greeting or an empty cart.

## Readers

A reader is a function that reads one fresh island's value for the visitor, such as a cart from the database, keyed by the visitor's cookie. Make one with `reader()` from `svelte-islands/server`, export it from `src/islands.server.ts`, and pass it to `fresh()` in place of a plain function:

```ts
/// file: src/islands.server.ts
import { reader } from "svelte-islands/server";
import { getCart } from "$lib/server/cart";

export const cart = reader(async (event) => getCart(event.cookies));
```

```ts
/// file: src/routes/cart/+page.server.ts
import { fresh } from "svelte-islands/server";
import { cart } from "../../islands.server";

export const load = async () => ({
  cart: await fresh("cart", cart, { items: [] }),
});
```

The reader gets the fresh request's event, so `event.cookies`, `event.locals`, and the headers are the visitor's own. It also gets `page`, the URL of the page the island is on, since the request itself goes to the parts prefix. A reader has to be exported from `src/islands.server.ts` to work this way. A reader that's defined inline, or not exported, still reads the value, but the fresh request falls back to rendering the whole page.

With a reader, the page's HTML carries a small signed token for each fresh island, under 1 KiB. The token is signed with HMAC-SHA-256 under `key`, which you export from `src/islands.server.ts` too:

```ts
/// file: src/islands.server.ts
import { reader } from "svelte-islands/server";
import { env } from "$env/dynamic/private";
import { getCart } from "$lib/server/cart";

export const key = env.ISLANDS_KEY;

export const cart = reader(async (event) => getCart(event.cookies));
```

Use a long random string, and give every server the same one, so a request that lands on another server can still verify its token. To rotate keys, pass an array: the first key signs new tokens, and the others are still accepted for older ones. If you don't export a `key`, each server process makes up its own, and the library logs `islands_fresh_key` once outside development. A request that reaches another server, or the same server after a restart, then can't verify its token, so it renders the whole page instead.

When the browser asks for the fresh islands, the server checks each token and runs the readers it names, so a request can't pick a reader itself. Each reader runs once per request, even when several islands use it. The server renders only the islands whose tokens it verified. If a reader throws, if a request has more than 64 tokens, or if a token doesn't verify, the server falls back to rendering the whole page.

Readers work on [prerendered](../40-build-and-deploy/30-prerendering.md) pages, too, which the whole-page render can't. See [what it costs](#what-it-costs-the-server) for the difference, and [when there's no server](#when-theres-no-server) for prerendered pages without readers.

## What it costs the server

Without a reader, the fresh request renders the _whole_ page again, which means every `load` function on the page runs for every visitor, even though only the fresh islands' HTML goes back. Caching the page makes the first paint fast, because the cached HTML arrives without waiting for the server, but it doesn't take work off the server: a page with a fresh island still costs one full render per visit, the same as a page you don't cache at all.

With a reader, the fresh request runs the reader and renders only its islands, and the page's `load` functions don't run. A page costs one reader call and one island render per visit, however large the rest of the page is. So readers are the way to go when the page is expensive to render, and a `fresh()` call given a plain function suits pages whose `load` functions are cheap, or whose expensive reads are cached on the server (a product catalog read from a cache rather than the database, for example).

If you can't use a reader, and only a small corner of an expensive page depends on the visitor, you can write an endpoint of your own that returns just that corner and read it with `fetch` from the island. It costs less, but you have to write it yourself.

Without a reader, the server remembers which pages have fresh islands, and a page whose render had none answers 404 to fresh requests for the next 30 seconds (the rebuild `cooldown`). So the endpoint can't be used to render pages that don't have fresh islands, over and over, bypassing your page cache.

## Keep each island to its own part

An island should read only the part it's given. Any other part it reads goes into the same response, so the response grows with every part an island touches.

## When there's no server

The request needs a server that can answer it. Without a reader, the request renders the page again, so a prerendered page fails: the endpoint answers `502 Bad Gateway`. In development, the server logs one warning for each such page, and in production it logs only one warning, so the log can't grow with every path someone asks for. The island shows its fallback. A static host has no endpoint at all, so the browser's request gets a `404`, and the island shows its fallback in the same way. Readers on a prerendered page avoid the `502`, since the server runs only the reader, but a static host still has no endpoint to answer.

Serve the page from a server, and cache the page itself, not the fresh content. Set the cache header in `load` with `setHeaders`:

```ts
/// file: src/routes/products/+page.server.ts
import { fresh } from "svelte-islands/server";

export const load = async ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "public, max-age=60" });
  return {
    visitor: await fresh(
      "visitor",
      () => ({ name: cookies.get("name") ?? "guest" }),
      { name: "guest" },
    ),
  };
};
```

The page is the same for everyone, so a shared cache can keep it for a minute. The fresh request is never cached, whatever the page's header says.

Fresh islands work on [shell pages](80-shell-pages.md) too, with the same request.
