---
title: How it works
description: What svelte-islands does on the server and in the browser: content-addressed parts, rebuilds, learned skeletons, static components, shell page scripts, readers for fresh islands, and scheduled hydration.
---

You don't need any of this to use the library, but it helps if you're debugging something (or you're just curious).

## On the server

The Vite plugin installs the server's handle and the transport into SvelteKit's hooks, so the server answers part requests before your own code runs.

`part` serializes the value, hashes the result, and keeps the text in memory and in your [store](../40-build-and-deploy/20-stores.md). A part of 4,096 characters or less goes into the page instead.

Deferred HTML is stored the same way, at `/_parts/<hash>.html`.

## Rebuilds and retries

If a part or deferred HTML is requested after the server no longer has it, the browser asks again with the page it came from, and the server reruns that page to recover it. If the data has changed since, the page reloads its data.

A failed fetch is retried after 1, 3, and 5 seconds before the island shows its failure state. A part the server can no longer rebuild is not retried.

The page's HTML names only the path a part came from, never the query, so a token in a link such as `/reset?token=...` doesn't end up in the markup or in a cached copy of the page. When the browser asks for a rebuild of a part from the page it's on, it adds that page's query itself.

## Learned skeletons

The server turns each island's rendered HTML into a skeleton made of bars and blocks. The browser does the same from the live DOM, saving what it learns in `localStorage`. Skeletons are kept per part name and size, and each one records the build it was learned in, so that the browser can drop a skeleton whose component styles have changed.

When content replaces a skeleton, the browser measures both and saves the difference for that range of widths, then pads the skeleton by that much the next time it shows. [Fitting the content](../20-core-concepts/40-skeletons.md#fitting-the-content) has the details.

`Await` also renders its children on the server once its promise resolves, and builds its skeleton from that HTML. So later visitors get a skeleton based on a server render that waited for the data.

## What each part needs

While the server renders an island, it records every other part the island reads, and writes the ones that are not inlined to `data-island-needs`. The browser loads them with the island's own part before it hydrates.

Without this, the island could render differently from the server's HTML, and Svelte would clear that block until the part arrived.

## Static components

A component that can never change is _static_. Its markup has no event handlers, bindings, actions, or store reads, and its script only imports, declares types, and defines plain functions and values. It has no state, no lifecycle functions, and no context.

The Vite plugin checks each component file and caches the result by its contents. Where a page, layout, or component renders a static component outside an `Island`, the plugin compiles that use so that the browser adopts the server's HTML without hydrating it. The component's code is not in the first load, and it's fetched when the browser is idle. After a client-side navigation, or when its props change, the component renders from its own chunk. An island whose snippet renders only static components is treated as `hydrate="never"`.

There's no wrapper element, so a static component works inside a `<table>`, a `<ul>`, or a `<p>`, and its scoped styles still apply.

## Shared observers

Islands with the same `margin` share one `IntersectionObserver`, so a page with hundreds of islands does not need hundreds of observers.

## Scheduled hydration

When several islands are ready at once, they hydrate one after another in slices of about 8 ms, and the browser gets the main thread back between slices to handle input and paint.

Islands that hydrate on interaction go first, then `visible` and `eager` islands, then `media` islands, then `idle` ones. An island with a held click moves to the front.

Islands that render in the browser (after a client-side navigation, or with `render="client"`) go through the same queue.

## Prefetching

An island that waits for a reader (`interaction`, `idle`, or `media`) doesn't download its data until then. Once the island comes within its `margin` of the viewport (320 pixels by default) and the browser is idle, the library fetches its part, the other parts it reads, and its code, all at low priority. Islands that wake on `visible` or `eager` skip this, since they download when they wake. Prefetching stops on slow connections and when someone has turned on data saving, and it's capped at 1 MiB per page. Set `prefetch={false}` to turn it off for one island.

## Code splitting and shell pages

With the [Vite plugin](../20-core-concepts/70-vite-plugin.md), the build moves each island's snippet into its own chunk, and the server records which chunk belongs to which island. A page that renders normally loads only the chunks of the islands it needs.

On a [shell page](../20-core-concepts/80-shell-pages.md), which is a page with `csr = false`, SvelteKit doesn't run its client, so something else has to boot the islands. The page's own instance script runs once in the browser. The plugin compiles it into a component with an empty template and mounts that with the page's `data`, `form`, and `params`, so its islands share live state and can call its functions. The server writes the islands' data, the page values they read, and their chunk names into a JSON script, along with a small module that starts them. The module loads each island's chunk only when that island needs it.

If the page's script can't run in the browser, the islands fall back to a copy of the page values they read, as on 1.x, and functions can't be passed to the islands. That happens when the page has no script, when it sets `islandsScript = false`, when it imports `$app/navigation`, `$app/forms`, a server-only module, or a package that isn't on the plugin's allowlist, or when its data can't be serialized.

## Fresh requests

A [fresh island](../20-core-concepts/90-fresh-islands.md) renders its fallback in the first response, so the page can be cached. The page's HTML carries a small signed token for each fresh island that has a [reader](../20-core-concepts/90-fresh-islands.md#readers). When the page loads, the browser asks for its fresh islands at `/_parts/fresh`, using the page's address, and the response is private, so shared caches never keep it.

With a reader, the server runs only that reader for this visitor and renders only that island. Without one, the server renders the whole page again for this visitor, collects its fresh islands and their parts, and sends them back. If the server can't do either, the islands keep the page's own values.

## Held input

Until an island is live, the library holds what the reader does in it, then replays it. A click on a button or another control that isn't a native form control is pressed again once the island hydrates. Links aren't held, since they navigate on their own. Native fields such as text inputs and checkboxes aren't intercepted, but the values someone typed or checked are kept when the island hydrates. A form submission is held and sent again with `requestSubmit`.

## Compact transport

If a part's value is plain data (objects, arrays, strings, numbers, booleans, `null`, and `undefined`), it is sent as packed JSON, in which:

- arrays of objects with the same keys are sent as columns
- repeated values, small objects, and lists are stored once and referred to by index
- runs of consecutive integers are sent as ranges
- arrays that are mostly zeros or nulls are sent as the positions of the other values

Arrays inside page data are packed the same way.

Anything else (dates, maps, nested objects referenced from more than one place) is sent in devalue's format.

There's one catch: a small object of plain values referenced from several places arrives as separate copies, so you should not rely on their identity.

On electionsarchive.com's pages, packed parts were 3 to 7 times smaller than devalue's output, and about half the size after gzip.
